import type { Project } from "@/core/Project";
import { Renderer } from "@/core/render/canvas2d/renderer";
import { Settings } from "@/core/service/Settings";
import type { StageObject } from "@/core/stage/stageObject/abstract/StageObject";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { getMultiLineTextSize, getTextSize } from "@/utils/font";
import { Vector } from "@graphif/data-structures";
import { Rectangle } from "@graphif/shapes";
import { BaseImporter } from "./BaseImporter";
import { layoutMermaidGraph, type MermaidLayoutSize } from "./MermaidLayout";
import { parseMermaidFlowchart } from "./MermaidParser";

export class MermaidImporter extends BaseImporter {
  constructor(project: Project) {
    super(project);
  }

  public import(text: string, diffLocation: Vector = Vector.getZero()): void {
    const model = parseMermaidFlowchart(text);
    if (model.items.length === 0 && model.edges.length === 0) {
      return;
    }

    const entityMap = new Map<string, TextNode | Section>();
    const nodeSizes = new Map<string, MermaidLayoutSize>();
    const containerTitleSizes = new Map<string, MermaidLayoutSize>();

    for (const item of model.items) {
      if (item.kind === "node") {
        const node = new TextNode(this.project, {
          text: item.label,
          collisionBox: new CollisionBox([new Rectangle(Vector.getZero(), Vector.getZero())]),
        });
        entityMap.set(item.id, node);
        nodeSizes.set(item.id, { width: node.rectangle.size.x, height: node.rectangle.size.y });
      } else {
        const titleSize = getTextSize(item.label, Renderer.FONT_SIZE);
        containerTitleSizes.set(item.id, { width: titleSize.x, height: titleSize.y });
      }
    }

    const edgeLabelSizes = new Map<number, MermaidLayoutSize>();
    for (const edge of model.edges) {
      if (!edge.label) continue;
      const size = getMultiLineTextSize(edge.label, Renderer.FONT_SIZE, 1.2);
      edgeLabelSizes.set(edge.order, { width: size.x, height: size.y });
    }

    const layout = layoutMermaidGraph({ model, nodeSizes, containerTitleSizes, edgeLabelSizes });

    for (const item of model.items) {
      const rect = layout.rects[item.id];
      if (!rect) {
        throw new Error(`Mermaid 布局缺少对象位置: ${item.id}`);
      }
      const location = diffLocation.add(new Vector(rect.x, rect.y));
      const size = new Vector(rect.width, rect.height);
      if (item.kind === "node") {
        entityMap.get(item.id)!.moveTo(location);
      } else {
        entityMap.set(
          item.id,
          new Section(this.project, {
            text: item.label,
            collisionBox: new CollisionBox([new Rectangle(location, size)]),
            children: [],
            borderStyle: Settings.sectionInitBorderStyle,
          }),
        );
      }
    }

    const edgeObjects = model.edges.map(
      (edge) =>
        new LineEdge(this.project, {
          associationList: [entityMap.get(edge.source)!, entityMap.get(edge.target)!],
          text: edge.label,
          lineType: edge.lineType,
          arrowType: Settings.defaultEdgeArrowType,
        }),
    );

    const addedObjects: StageObject[] = [];
    try {
      for (const item of model.items) {
        const entity = entityMap.get(item.id)!;
        this.project.stageManager.add(entity, true);
        addedObjects.push(entity);
      }
      for (const item of model.items) {
        if (!item.parentId) continue;
        const parent = entityMap.get(item.parentId);
        const child = entityMap.get(item.id);
        if (!(parent instanceof Section) || !child) {
          throw new Error(`Mermaid 分组归属无效: ${item.id}`);
        }
        this.project.sectionInOutManager.attachEntityToSection(child, parent);
      }
      for (const edge of edgeObjects) {
        this.project.stageManager.add(edge, true);
        addedObjects.push(edge);
      }

      this.project.stageManager.updateReferences();
      this.project.historyManager.recordStep();
    } catch (error) {
      for (const entity of entityMap.values()) {
        if (entity instanceof Section) {
          entity.children = [];
        }
        entity.parentSection = null;
      }
      for (const object of addedObjects.reverse()) {
        this.project.stageManager.delete(object);
      }
      this.project.stageManager.updateReferences();
      throw error;
    }
  }
}
