import { Settings } from "@/core/service/Settings";
import { LineEdge } from "@/core/stage/stageObject/association/LineEdge";
import { CollisionBox } from "@/core/stage/stageObject/collisionBox/collisionBox";
import { Circle } from "@graphif/shapes";
import { HitStroke } from "@/core/stage/stageObject/collisionBox/HitStroke";
import { getLineEdgeStrokeRadius, getLineEdgeVisualGeometry } from "./LineEdgeVisualGeometry";

export namespace EdgeCollisionBoxGetter {
  /**
   * 初始化边的渲染器
   */
  export function init() {
    Settings.watch("lineStyle", updateState);
  }

  let currentStyle: Settings["lineStyle"];
  const cache = new WeakMap<
    LineEdge,
    {
      signature: string;
      box: CollisionBox;
    }
  >();

  function updateState(style: Settings["lineStyle"]) {
    currentStyle = style;
  }

  /**
   * 根据不同的设置状态，以及edge，动态获取edge的碰撞箱
   * @param edge
   */
  export function getCollisionBox(edge: LineEdge): CollisionBox {
    const cached = cache.get(edge);
    const { signature, box } = computeCollisionBox(edge);
    if (cached?.signature === signature) return cached.box;
    cache.set(edge, { signature, box });
    return box;
  }

  function computeCollisionBox(edge: LineEdge): { signature: string; box: CollisionBox } {
    if (edge.source.uuid === edge.target.uuid) {
      const sourceEntityRect = edge.source.collisionBox.getRectangle();
      return {
        signature: `cycle:${edge.source.uuid}:${sourceEntityRect.location.toString()}:${sourceEntityRect.size.toString()}`,
        box: new CollisionBox([new Circle(sourceEntityRect.location, sourceEntityRect.size.y / 2)]),
      };
    }
    const geometry = getLineEdgeVisualGeometry(edge, currentStyle);
    const signature = JSON.stringify({
      width: geometry.width,
      lineType: geometry.lineType,
      segments: geometry.segments.map((segment) => [segment.start.x, segment.start.y, segment.end.x, segment.end.y]),
    });
    return {
      signature,
      box: new CollisionBox([
        new HitStroke(geometry.segments, getLineEdgeStrokeRadius(geometry.width, geometry.lineType)),
      ]),
    };
  }
}
