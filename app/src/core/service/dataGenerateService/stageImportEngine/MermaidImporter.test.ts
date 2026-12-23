// @vitest-environment jsdom

import { beforeEach, describe, expect, it, vi } from "vitest";
import { Vector } from "@graphif/data-structures";

const settings = vi.hoisted(() => ({
  defaultFontFamily: "sans-serif",
  isEnableEntityCollision: false,
  isEnableSectionCollision: false,
  defaultEdgeLineType: "solid",
  defaultEdgeArrowType: "default",
  enableAutoEdgeWidth: false,
  lineStyle: "straight",
  sectionInitBorderStyle: "solid",
  textNodeInitBorderStyle: "solid",
}));

vi.hoisted(() => {
  const context = {
    font: "",
    measureText(text: string) {
      const fontSize = Number(/(\d+(?:\.\d+)?)px/.exec(this.font)?.[1] ?? 100);
      const width = Array.from(text).reduce(
        (total, character) => total + (/[\u2e80-\u9fff\uf900-\ufaff]/u.test(character) ? 1 : 0.6),
        0,
      );
      return { width: width * fontSize };
    },
  };
  Object.defineProperty(HTMLCanvasElement.prototype, "getContext", {
    configurable: true,
    value: vi.fn(() => context),
  });
});

vi.mock("@/core/service/Settings", () => ({ Settings: settings }));
vi.mock("@/core/Project", () => ({
  Project: class Project {},
  service: (id: string) => (target: { id?: string }) => {
    target.id = id;
    return target;
  },
}));
vi.mock("@/core/render/canvas2d/renderer", () => ({
  Renderer: {
    FONT_SIZE: 32,
    NODE_PADDING: 14,
    NODE_ROUNDED_RADIUS: 16,
  },
}));
vi.mock("../../dataManageService/copyEngine/copyEngineUtils", () => ({
  CopyEngineUtils: {
    getAllStageObjectFromEntities: (project: { stageManager: { getStageObjects: () => unknown[] } }) =>
      project.stageManager.getStageObjects(),
  },
}));
vi.mock("@/core/stage/stageObject/tools/entityDetailsManager", () => ({
  DetailsManager: class DetailsManager {
    static detailsToMarkdown() {
      return "";
    }
  },
}));
vi.mock("@/core/service/feedbackService/SoundService", () => ({ SoundService: { play: {} } }));
vi.mock("@/core/service/feedbackService/effectEngine/effectMachine", () => ({
  Effects: class Effects {
    addMoveShadow() {}
    addEffect() {}
    addEffects() {}
  },
}));

beforeEach(() => {
  document.body.innerHTML = "";
});

import { Association } from "@/core/stage/stageObject/abstract/Association";
import { Entity } from "@/core/stage/stageObject/abstract/StageEntity";
import { StageObject } from "@/core/stage/stageObject/abstract/StageObject";
import { Effects } from "@/core/service/feedbackService/effectEngine/effectMachine";
import { StageManager } from "@/core/stage/stageManager/StageManager";
import { NodeConnector } from "@/core/stage/stageManager/concreteMethods/StageNodeConnector";
import { SectionInOutManager } from "@/core/stage/stageManager/concreteMethods/StageSectionInOutManager";
import { SectionCollisionSolver } from "@/core/stage/stageManager/concreteMethods/SectionCollisionSolver";
import { SectionMethods } from "@/core/stage/stageManager/basicMethods/SectionMethods";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { Section } from "@/core/stage/stageObject/entity/Section";
import { TextNode } from "@/core/stage/stageObject/entity/TextNode";
import { MermaidExporter } from "../stageExportEngine/MermaidExporter";
import { StageImport } from "./stageImportEngine";

type TestProject = {
  stage: StageObject[];
  sectionMoveDepth: number;
  sectionMoveEffects?: unknown;
  sectionCollisionSolver: SectionCollisionSolver;
  effects: Effects;
  historyManager: {
    entries: StageObject[][];
    recordStep: ReturnType<typeof vi.fn>;
    get: (index: number) => StageObject[];
  };
  stageManager: {
    add(stageObject: StageObject, skipUpdateReferences?: boolean): void;
    get(uuid: string): StageObject | undefined;
    getStageObjects(): StageObject[];
    getEntities(): Entity[];
    getSections(): Section[];
    getAssociations(): Association[];
    getLineEdges(): LineEdge[];
    isEntityExists(uuid: string): boolean;
    delete(stageObject: StageObject): void;
    updateReferences(): void;
  };
  nodeConnector: NodeConnector;
  sectionInOutManager: SectionInOutManager;
  sectionMethods: SectionMethods;
};

function createProject() {
  const historyEntries: StageObject[][] = [];
  const project = {
    stage: [] as StageObject[],
    sectionMoveDepth: 0,
    sectionCollisionSolver: {
      solveOverlaps: vi.fn(),
    },
    effects: new Effects(undefined as never),
    historyManager: {
      entries: historyEntries,
      recordStep: vi.fn(),
      get: (index: number) => historyEntries[index] ?? [],
    },
  } as unknown as TestProject;

  project.stageManager = new StageManager(project as never) as never;
  project.nodeConnector = new NodeConnector(project as never);
  project.sectionInOutManager = new SectionInOutManager(project as never);
  project.sectionMethods = new SectionMethods(project as never);
  project.historyManager.recordStep.mockImplementation(() => {
    historyEntries.push([...project.stage]);
  });
  return {
    project,
    stageImport: new StageImport(project as never),
  };
}

function entities(project: ReturnType<typeof createProject>["project"]) {
  return project.stageManager.getEntities();
}

function edges(project: ReturnType<typeof createProject>["project"]) {
  return project.stageManager.getLineEdges();
}

describe("MermaidImporter public import seam", () => {
  it("parses flowchart direction, quoted labels, semicolons and chained edges", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(
      'flowchart TD;\nA["入口"] --> B["校验"]; A --> C["失败"]; A -->|"开启同步"| B; A -.-> C; A ==> B; B --> C',
      new Vector(100, 200),
    );

    const nodes = entities(project).filter((entity) => entity instanceof TextNode) as TextNode[];
    expect(nodes.map((node) => node.text).sort()).toEqual(["入口", "失败", "校验"].sort());
    expect(entities(project).some((entity) => entity instanceof Section)).toBe(false);
    expect(edges(project)).toHaveLength(6);
    expect(
      edges(project).map((edge) => [
        (edge.source as TextNode).text,
        (edge.target as TextNode).text,
        edge.text,
        edge.lineType,
      ]),
    ).toEqual(
      expect.arrayContaining([
        ["入口", "校验", "", "solid"],
        ["入口", "校验", "开启同步", "solid"],
        ["入口", "失败", "", "solid"],
        ["入口", "失败", "", "dashed"],
        ["入口", "校验", "", "double"],
        ["校验", "失败", "", "solid"],
      ]),
    );
    expect(Math.min(...nodes.map((node) => node.rectangle.left))).toBe(100);
    expect(Math.min(...nodes.map((node) => node.rectangle.top))).toBe(200);
    expect(project.historyManager.get(0).length).toBeGreaterThan(0);
  });

  it.each([
    ["TD", "vertical"],
    ["TB", "vertical"],
    ["LR", "horizontal"],
  ] as const)("lays out %s chains in declaration order", (direction, axis) => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`graph ${direction}\nA[开始] --> B[处理] --> C[结束]`);
    const [a, b, c] = ["开始", "处理", "结束"].map(
      (text) => entities(project).find((entity) => entity instanceof TextNode && entity.text === text) as TextNode,
    );

    expect(a).toBeDefined();
    expect(b).toBeDefined();
    expect(c).toBeDefined();
    if (axis === "vertical") {
      expect(a.rectangle.bottom).toBeLessThan(b.rectangle.top);
      expect(b.rectangle.bottom).toBeLessThan(c.rectangle.top);
    } else {
      expect(a.rectangle.right).toBeLessThan(b.rectangle.left);
      expect(b.rectangle.right).toBeLessThan(c.rectangle.left);
    }
  });

  it.each(["RL", "BT"] as const)("reverses %s layout coordinates", (direction) => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`flowchart ${direction}\nA --> B --> C`);
    const [a, b, c] = ["A", "B", "C"].map(
      (text) => entities(project).find((entity) => entity instanceof TextNode && entity.text === text) as TextNode,
    );

    if (direction === "RL") {
      expect(a.rectangle.left).toBeGreaterThan(b.rectangle.right);
      expect(b.rectangle.left).toBeGreaterThan(c.rectangle.right);
    } else {
      expect(a.rectangle.top).toBeGreaterThan(b.rectangle.bottom);
      expect(b.rectangle.top).toBeGreaterThan(c.rectangle.bottom);
    }
  });

  it("only creates Sections for explicit nested subgraphs and keeps empty subgraphs", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`flowchart TD
subgraph outer["外容器"]
  subgraph inner["内层组"]
    a[组内节点] --> b[章节说明]
  end
  subgraph empty["空分组"]
  end
  external[普通容器标题] --> a
end`);

    const sections = entities(project).filter((entity) => entity instanceof Section) as Section[];
    const textNodes = entities(project).filter((entity) => entity instanceof TextNode) as TextNode[];
    expect(sections.map((section) => section.text).sort()).toEqual(["外容器", "内层组", "空分组"].sort());
    expect(textNodes.map((node) => node.text).sort()).toEqual(["组内节点", "章节说明", "普通容器标题"].sort());
    const outer = sections.find((section) => section.text === "外容器")!;
    const inner = sections.find((section) => section.text === "内层组")!;
    const empty = sections.find((section) => section.text === "空分组")!;
    expect(inner.parentSection).toBe(outer);
    expect(empty.parentSection).toBe(outer);
    expect(textNodes.find((node) => node.text === "组内节点")?.parentSection).toBe(inner);
    expect(textNodes.find((node) => node.text === "章节说明")?.parentSection).toBe(inner);
    expect(textNodes.find((node) => node.text === "普通容器标题")?.parentSection).toBe(outer);
    expect(inner.rectangle.isAbsoluteIn(outer.rectangle)).toBe(true);
    expect(empty.rectangle.isAbsoluteIn(outer.rectangle)).toBe(true);
    expect(empty.rectangle.size.x).toBeGreaterThanOrEqual(100);
    expect(empty.rectangle.size.y).toBeGreaterThanOrEqual(100);
    expect(inner.rectangle.isCollideWith(empty.rectangle)).toBe(false);
  });

  it("measures long Chinese labels before layout and keeps nodes and edge labels separated", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`flowchart TD
root[这是一个非常非常长的中文起始节点标题] -->|开启批量数据同步并校验结果| left[同样很长的中文分支节点]
root -->|另一个需要完整显示的长标签| right[第三个不会重叠的节点]
left --> merge[汇总结果]
right --> merge`);

    const nodeRects = entities(project)
      .filter((entity) => entity instanceof TextNode)
      .map((entity) => entity.rectangle);
    const byText = (text: string) =>
      entities(project).find((entity) => entity instanceof TextNode && entity.text === text) as TextNode;
    expect(byText("这是一个非常非常长的中文起始节点标题").rectangle.bottom).toBeLessThan(
      byText("同样很长的中文分支节点").rectangle.top,
    );
    expect(byText("这是一个非常非常长的中文起始节点标题").rectangle.bottom).toBeLessThan(
      byText("第三个不会重叠的节点").rectangle.top,
    );
    expect(byText("同样很长的中文分支节点").rectangle.bottom).toBeLessThan(byText("汇总结果").rectangle.top);
    expect(byText("第三个不会重叠的节点").rectangle.bottom).toBeLessThan(byText("汇总结果").rectangle.top);
    for (let first = 0; first < nodeRects.length; first++) {
      for (let second = first + 1; second < nodeRects.length; second++) {
        expect(nodeRects[first].isCollideWith(nodeRects[second])).toBe(false);
      }
    }
    for (const edge of edges(project)) {
      expect(edge.textRectangle.isCollideWith(edge.source.collisionBox.getRectangle())).toBe(false);
      expect(edge.textRectangle.isCollideWith(edge.target.collisionBox.getRectangle())).toBe(false);
      for (const node of entities(project).filter((entity) => entity instanceof TextNode)) {
        expect(edge.textRectangle.isCollideWith(node.rectangle)).toBe(false);
      }
    }
  });

  it("keeps cross-container edges readable and retains back edges", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`flowchart TD
subgraph sourceGroup["来源组"]
  a[输入] --> b[解析]
end
subgraph targetGroup["目标组"]
  c[渲染] --> d[导出]
end
b -->|跨组同步| c
d -.-> a`);

    expect(edges(project)).toHaveLength(4);
    expect(edges(project).map((edge) => edge.lineType)).toContain("dashed");
    const sourceGroup = entities(project).find(
      (entity) => entity instanceof Section && entity.text === "来源组",
    ) as Section;
    const targetGroup = entities(project).find(
      (entity) => entity instanceof Section && entity.text === "目标组",
    ) as Section;
    expect(sourceGroup.collisionBox.getRectangle().isCollideWith(targetGroup.collisionBox.getRectangle())).toBe(false);
    expect(sourceGroup.rectangle.bottom).toBeLessThan(targetGroup.rectangle.top);
    for (const section of [sourceGroup, targetGroup]) {
      for (const child of section.children) {
        expect(child.collisionBox.getRectangle().isAbsoluteIn(section.collisionBox.getRectangle())).toBe(true);
      }
    }
    for (const edge of edges(project)) {
      for (const node of entities(project).filter((entity) => entity instanceof TextNode)) {
        expect(edge.textRectangle.isCollideWith(node.rectangle)).toBe(false);
      }
    }
  });

  it("keeps labeled cross-container edges clear of every node", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`flowchart LR
subgraph sourceGroup["来源组"]
  a[输入] --> b[解析]
end
subgraph targetGroup["目标组"]
  c[渲染] --> d[导出]
end
b -->|跨组同步并校验| c
d -.->|回退| a`);

    const nodes = entities(project).filter((entity) => entity instanceof TextNode) as TextNode[];
    for (const edge of edges(project)) {
      if (!edge.text) continue;
      for (const node of nodes) {
        expect(edge.textRectangle.isCollideWith(node.rectangle)).toBe(false);
      }
    }
  });

  it("spreads opposing labeled edges instead of stacking their labels", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`flowchart TD
subgraph sourceGroup["来源组"]
  a[输入] --> b[解析]
end
subgraph targetGroup["目标组"]
  c[渲染] --> d[导出]
end
b -->|跨组同步并校验| c
d -->|回退结果| a`);

    const labeledEdges = edges(project).filter((edge) => edge.text);
    expect(labeledEdges).toHaveLength(2);
    expect(labeledEdges[0].textRectangle.isCollideWith(labeledEdges[1].textRectangle)).toBe(false);
    const nodes = entities(project).filter((entity) => entity instanceof TextNode);
    for (const edge of labeledEdges) {
      for (const node of nodes) {
        if (node.uuid === edge.source.uuid || node.uuid === edge.target.uuid) continue;
        expect(node.rectangle.isCollideWithLine(edge.bodyLine)).toBe(false);
      }
    }
  });

  it("keeps section endpoints centered while spreading labeled edges", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`flowchart TD
subgraph group["分组"]
  inner[内容]
end
outside[外部]
group -->|分组同步| outside
outside -->|回退结果| group`);

    const section = entities(project).find((entity) => entity instanceof Section) as Section;
    const labeledEdges = edges(project).filter((edge) => edge.text);
    expect(labeledEdges).toHaveLength(2);
    expect(labeledEdges.every((edge) => edge.shiftingIndex !== 0)).toBe(true);
    for (const edge of labeledEdges) {
      if (edge.source instanceof Section) {
        expect(edge.sourceRectangleRate.x).toBe(0.5);
        expect(edge.sourceRectangleRate.y).toBe(0.5);
      }
      if (edge.target instanceof Section) {
        expect(edge.targetRectangleRate.x).toBe(0.5);
        expect(edge.targetRectangleRate.y).toBe(0.5);
      }
    }
    expect(labeledEdges[0].textRectangle.isCollideWith(labeledEdges[1].textRectangle)).toBe(false);
    expect(section.children).toHaveLength(1);
  });

  it("spreads three parallel labeled edges without stacking labels", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`flowchart TD
A[起点] -->|同步数据| B[终点]
A -->|校验结果| B
B -->|返回状态| A`);

    const labeledEdges = edges(project).filter((edge) => edge.text);
    expect(labeledEdges).toHaveLength(3);
    for (let left = 0; left < labeledEdges.length; left++) {
      for (let right = left + 1; right < labeledEdges.length; right++) {
        expect(labeledEdges[left].textRectangle.isCollideWith(labeledEdges[right].textRectangle)).toBe(false);
      }
    }
  });

  it("rejects invalid or incomplete source without creating partial objects or history", () => {
    const { project, stageImport } = createProject();
    const before = [...project.stage];

    expect(() =>
      stageImport.addNodeMermaidByText(`flowchart TD
A --> B
subgraph broken["未闭合"]`),
    ).toThrow(/subgraph|未闭合|结束/i);

    expect(project.stage).toEqual(before);
    expect(project.historyManager.get(0)).toEqual([]);
    expect(project.historyManager.get(1)).toEqual([]);

    expect(() => stageImport.addNodeMermaidByText("sequenceDiagram\nA->>B: hello")).toThrow(/不支持|sequenceDiagram/i);
    expect(project.stage).toEqual(before);

    expect(() => stageImport.addNodeMermaidByText("flowchart TD\nA --> B\nC --- D")).toThrow(/连线语法/i);
    expect(project.stage).toEqual(before);
    expect(project.historyManager.get(0)).toEqual([]);
  });

  it("ignores comments, class/style directives and explicit class assignments", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`%%{init: {"theme":"dark"}}%%
flowchart LR
classDef hot fill:#f00
A["热点"]:::hot --> B["终点"]
style A fill:#f00
linkStyle 0 stroke:#f00
class A hot`);

    expect(
      entities(project)
        .filter((entity) => entity instanceof TextNode)
        .map((node) => node.text),
    ).toEqual(["热点", "终点"]);
    expect(edges(project)).toHaveLength(1);
  });

  it("parses common Mermaid node shapes without leaking shape syntax into labels", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`flowchart TD
A("圆角 (v2)") --> B((圆形)) --> C{判断}
C --> D([胶囊]) --> E{{六边形}} --> F[[子流程]]
F --> G[(数据库)] --> H>非对称] --> I[don't stop]`);

    const labels = entities(project)
      .filter((entity) => entity instanceof TextNode)
      .map((node) => node.text);
    expect(labels).toEqual(["圆角 (v2)", "圆形", "判断", "胶囊", "六边形", "子流程", "数据库", "非对称", "don't stop"]);
    expect(edges(project)).toHaveLength(8);
  });

  it("keeps self-loop labels outside the node and preserves cycle edges", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`flowchart TD
A[自环] -->|重试| A
A --> B[结束]`);

    expect(edges(project)).toHaveLength(2);
    const selfLoop = edges(project).find((edge) => edge.source === edge.target)!;
    expect(selfLoop.text).toBe("重试");
    expect(selfLoop.textRectangle.isCollideWith(selfLoop.source.collisionBox.getRectangle())).toBe(false);
  });

  it("keeps quoted semicolons and comment-like text inside labels", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`flowchart LR
A['first; %% literal'] --> B["second; %% literal"]
B --> C[third]
%% trailing comment`);

    expect(
      entities(project)
        .filter((entity) => entity instanceof TextNode)
        .map((node) => node.text),
    ).toEqual(["first; %% literal", "second; %% literal", "third"]);
    expect(edges(project)).toHaveLength(2);
  });

  it("parses long chains and long labels in linear passes", () => {
    const { project, stageImport } = createProject();
    const label = "长标签".repeat(800);
    const chain = Array.from({ length: 120 }, (_, index) => `node${index}`).join(" --> ");
    stageImport.addNodeMermaidByText(`flowchart LR\n${chain}\nnode119 -->|${label}| node0`);

    expect(entities(project).filter((entity) => entity instanceof TextNode)).toHaveLength(120);
    expect(edges(project)).toHaveLength(120);
    expect(edges(project).at(-1)?.text).toBe(label);
  });

  it("lays out disconnected roots deterministically without overlapping them", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`flowchart LR
rootA[根 A] --> childA[子 A]
rootB[根 B] --> childB[子 B]
isolated[孤立节点]`);

    const nodes = entities(project).filter((entity) => entity instanceof TextNode) as TextNode[];
    expect(nodes.map((node) => node.text)).toEqual(["根 A", "子 A", "根 B", "子 B", "孤立节点"]);
    for (let first = 0; first < nodes.length; first++) {
      for (let second = first + 1; second < nodes.length; second++) {
        expect(nodes[first].rectangle.isCollideWith(nodes[second].rectangle)).toBe(false);
      }
    }
    const byText = (text: string) => nodes.find((node) => node.text === text)!;
    expect(byText("根 A").rectangle.right).toBeLessThan(byText("子 A").rectangle.left);
    expect(byText("根 B").rectangle.right).toBeLessThan(byText("子 B").rectangle.left);
  });

  it("keeps deeply nested containers inside their parents and preserves cycle edges", () => {
    const { project, stageImport } = createProject();
    stageImport.addNodeMermaidByText(`flowchart TD
subgraph level1["一级容器"]
  subgraph level2["二级容器"]
    subgraph level3["三级容器"]
      a[起点] --> b[处理]
    end
  end
end
b -->|重试| a
a --> exit[出口]`);

    const sections = entities(project).filter((entity) => entity instanceof Section) as Section[];
    const level1 = sections.find((section) => section.text === "一级容器")!;
    const level2 = sections.find((section) => section.text === "二级容器")!;
    const level3 = sections.find((section) => section.text === "三级容器")!;
    expect(level2.parentSection).toBe(level1);
    expect(level3.parentSection).toBe(level2);
    expect(level2.rectangle.isAbsoluteIn(level1.rectangle)).toBe(true);
    expect(level3.rectangle.isAbsoluteIn(level2.rectangle)).toBe(true);
    expect(
      edges(project)
        .map((edge) => edge.text)
        .sort(),
    ).toEqual(["", "", "重试"].sort());
  });

  it("is deterministic across repeated imports", () => {
    const source = `flowchart TD
subgraph g1["组一"]
  a --> b
end
subgraph g2["组二"]
  c --> d
end
b --> c
c --> b`;
    const first = createProject();
    const second = createProject();
    first.stageImport.addNodeMermaidByText(source, new Vector(50, 70));
    second.stageImport.addNodeMermaidByText(source, new Vector(50, 70));
    const snapshot = (project: ReturnType<typeof createProject>["project"]) => ({
      sections: entities(project)
        .filter((entity) => entity instanceof Section)
        .map((section) => [
          section.text,
          section.rectangle,
          section.children.map((child) => (child instanceof TextNode || child instanceof Section ? child.text : "")),
        ]),
      nodes: entities(project)
        .filter((entity) => entity instanceof TextNode)
        .map((node) => [node.text, node.rectangle]),
      edges: edges(project).map((edge) => [
        (edge.source as TextNode).text,
        (edge.target as TextNode).text,
        edge.text,
        edge.lineType,
        edge.shiftingIndex,
        edge.sourceRectangleRate,
        edge.targetRectangleRate,
        edge.textRectangle,
      ]),
    });
    expect(snapshot(second.project)).toEqual(snapshot(first.project));
  });

  it("round-trips the exporter output without losing nested groups or typed labeled edges", () => {
    const original = createProject();
    original.stageImport.addNodeMermaidByText(`flowchart TD
subgraph outer["外组"]
  subgraph inner["内组"]
    a["入口 &quot;A&quot;<br>下一行"] --> b["校验 (v2)"]
  end
  subgraph empty["空分组"]
  end
end
a -. "回退" .-> c[终点]
b == "重点" ==> c`);

    const exported = new MermaidExporter(original.project as never).export(entities(original.project));
    const imported = createProject();
    imported.stageImport.addNodeMermaidByText(exported);

    const semantics = (project: ReturnType<typeof createProject>["project"]) => ({
      sections: entities(project)
        .filter((entity) => entity instanceof Section)
        .map((section) => [section.text, section.parentSection?.text ?? null])
        .sort(),
      nodes: entities(project)
        .filter((entity) => entity instanceof TextNode)
        .map((node) => [node.text, node.parentSection?.text ?? null])
        .sort(),
      edges: edges(project)
        .map((edge) => [
          (edge.source as TextNode | Section).text,
          (edge.target as TextNode | Section).text,
          edge.text,
          edge.lineType,
        ])
        .sort(),
    });

    expect(semantics(imported.project)).toEqual(semantics(original.project));
    expect(exported).toContain("subgraph");
    expect(exported).toContain('-. "回退" .->');
    expect(exported).toContain('== "重点" ==>');
  });
});
