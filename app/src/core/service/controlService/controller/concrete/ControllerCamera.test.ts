import { beforeEach, describe, expect, it, vi } from "vitest";
import { Vector } from "@graphif/data-structures";

vi.mock("@/core/service/Settings", () => ({
  Settings: {
    enableWindowsTouchPad: true,
    windowsWheelDeviceMode: "auto",
    moveAmplitude: 2,
    moveFriction: 0.1,
    scaleExponent: 0.2,
    scaleCameraByMouseLocation: true,
    mouseWheelMode: "zoom",
    mouseWheelModeReverse: false,
    mouseWheelWithShiftMode: "zoom",
    mouseWheelWithShiftModeReverse: false,
    mouseWheelWithCtrlMode: "zoom",
    mouseWheelWithCtrlModeReverse: false,
    mouseWheelWithAltMode: "zoom",
    mouseWheelWithAltModeReverse: false,
    mouseSideWheelMode: "zoom",
  },
}));
vi.mock("@/core/Project", () => ({ Project: class {}, service: () => (value: unknown) => value }));
vi.mock("@/core/service/feedbackService/SoundService", () => ({ SoundService: {} }));
vi.mock("@/core/stage/stageObject/abstract/StageEntity", () => ({ Entity: class {} }));
vi.mock("@/core/service/feedbackService/effectEngine/concrete/MouseTipFeedbackEffect", () => ({
  MouseTipFeedbackEffect: { default: vi.fn(() => ({})) },
}));
vi.mock("@/utils/externalOpen", () => ({ openBrowserOrFileByEntity: vi.fn() }));
vi.mock("@/utils/platform", () => ({ isMac: false, isIpad: false }));
vi.stubGlobal("WheelEvent", { DOM_DELTA_PIXEL: 0 });

import { ControllerCameraClass } from "./ControllerCamera";
import type { Project } from "@/core/Project";
import { Camera } from "@/core/stage/Camera";
import { Settings } from "@/core/service/Settings";
import { ControllerInput } from "../ControllerInput";
import capture from "./ControllerCamera.wheelCapture.json";

beforeEach(() => {
  vi.stubGlobal("window", new EventTarget());
  Settings.enableWindowsTouchPad = true;
  Settings.windowsWheelDeviceMode = "auto";
  Settings.mouseWheelMode = "zoom";
  Settings.mouseWheelModeReverse = false;
  Settings.mouseWheelWithShiftMode = "zoom";
  Settings.mouseWheelWithShiftModeReverse = false;
  Settings.mouseWheelWithCtrlMode = "zoom";
  Settings.mouseWheelWithCtrlModeReverse = false;
  Settings.mouseWheelWithAltMode = "zoom";
  Settings.mouseWheelWithAltModeReverse = false;
  Settings.mouseSideWheelMode = "zoom";
});

function setup() {
  const project = {
    controller: {
      isCameraLocked: false,
      pressingKeySet: new Set<string>(),
      isMouseDown: [false, false, false],
      setCursorName: vi.fn(),
    },
    canvas: { clientToView: (x: number, y: number) => new Vector(x, y) },
    renderer: {
      w: 100,
      h: 100,
      transformView2World: (p: Vector) =>
        p.subtract(new Vector(50, 50)).divide(camera.currentScale).add(camera.location),
      transformWorld2View: (p: Vector) =>
        p.subtract(camera.location).multiply(camera.currentScale).add(new Vector(50, 50)),
    },
    effects: {
      addEffect: vi.fn(),
    },
  } as unknown as Project;
  const camera = (project.camera = new Camera(project));
  camera.targetScale = 2;
  Object.assign(camera, { hasResetOnOpen: true });
  return { camera, project, control: new ControllerCameraClass(project) };
}
const wheel = (values: Partial<WheelEvent>) =>
  ({
    deltaMode: 0,
    deltaX: 0,
    deltaY: 0,
    clientX: 50,
    clientY: 50,
    timeStamp: 1000,
    ctrlKey: false,
    ...values,
  }) as WheelEvent;

describe("trackpad camera handoff", () => {
  it.each([1e-6, 1e6])("supports gesture zoom beyond the old limits at %s", (scale) => {
    const { camera, project } = setup();
    camera.applyGesture(new Vector(50, 50), new Vector(60, 60), scale);
    expect(camera.currentScale).toBe(scale);
    expect(project.renderer.transformWorld2View(Vector.getZero()).x).toBeCloseTo(60);
    const location = camera.location.clone();
    for (let i = 0; i < 10; i++) camera.tick();
    expect(camera.currentScale).toBe(scale);
    expect(camera.location).toEqual(location);
  });
  it.each([0.000001, 1000000])("keeps wheel zoom proportional at %s", (scale) => {
    const { camera, control } = setup();
    Object.assign(control, { lastZoomFeedbackTime: 0 });
    camera.currentScale = camera.targetScale = scale;
    const wheelControl = control as unknown as {
      applyWheelZoom: (delta: number, time: number, mode: number) => void;
    };
    wheelControl.applyWheelZoom(-100, 0, 0);
    expect(camera.targetScale / scale).toBeCloseTo(Math.exp(0.14));
    wheelControl.applyWheelZoom(100, 0, 0);
    expect(camera.targetScale).toBeCloseTo(scale);
  });
  it("direct panning clears velocity, queued movement and old zoom targets", () => {
    const { camera, control } = setup();
    camera.speed = new Vector(5, 3);
    camera.accelerateCommander = new Vector(1, 1);
    camera.isStartZoomIn = true;
    camera.bombMove(new Vector(1000, 1000));
    control.mousewheel(wheel({ deltaX: 20, deltaY: 12 }));
    for (let i = 0; i < 240; i++) camera.tick();
    expect(camera.location).toEqual(new Vector(5, 3));
    expect(camera.currentScale).toBe(1);
  });
  it("mouse drag survives a zoom between pointer moves without snapping to the old world anchor", () => {
    const { camera, control, project } = setup();
    project.controller.isMouseDown[1] = true;
    control.mousedown({ button: 1, clientX: 50, clientY: 50 } as MouseEvent);
    control.mousemove({ clientX: 60, clientY: 50 } as MouseEvent);
    expect(camera.location.x).toBe(-10);
    control.mousewheel(wheel({ ctrlKey: true, deltaY: -10, clientX: 60, timeStamp: 1000 }));
    const location = camera.location.x;
    control.mousemove({ clientX: 60, clientY: 50 } as MouseEvent);
    expect(camera.location.x).toBe(location);
    control.mouseup({ button: 1 } as MouseEvent);
    expect(control.isUsingMouseGrabMove).toBe(false);
  });
  it("combines pinch and pan and stays completely still for 240 ticks after release", () => {
    const { camera, control, project } = setup();
    control.mousewheel(wheel({ ctrlKey: true, deltaY: 0 }));
    const anchor = new Vector(0, 0);
    control.mousewheel(wheel({ ctrlKey: true, deltaY: -10, clientX: 70, clientY: 60, timeStamp: 1016 }));
    expect(project.renderer.transformWorld2View(anchor).x).toBeCloseTo(70);
    expect(project.renderer.transformWorld2View(anchor).y).toBeCloseTo(60);
    control.mousewheel(wheel({ ctrlKey: true, deltaY: 0, clientX: 80, clientY: 65, timeStamp: 1032 }));
    const location = camera.location.clone(),
      scale = camera.currentScale;
    for (let i = 0; i < 240; i++) camera.tick();
    expect(camera.location).toEqual(location);
    expect(camera.currentScale).toBe(scale);
    expect(camera.speed.isZero()).toBe(true);
  });
  it("handles touch-screen pinch with the same anchor and leaves no release acceleration", () => {
    const { camera, control, project } = setup();
    const touches = (points: number[][]) =>
      ({
        touches: points.map(([clientX, clientY]) => ({ clientX, clientY })),
        preventDefault: vi.fn(),
      }) as unknown as TouchEvent;
    control.touchstart(
      touches([
        [30, 50],
        [70, 50],
      ]),
    );
    control.touchmove(
      touches([
        [20, 60],
        [100, 60],
      ]),
    );
    expect(camera.currentScale).toBe(2);
    expect(project.renderer.transformWorld2View(new Vector(0, 0))).toEqual(new Vector(60, 60));
    control.touchend(touches([]));
    const location = camera.location.clone();
    for (let i = 0; i < 240; i++) camera.tick();
    expect(camera.location).toEqual(location);
  });
  it("keeps the current gesture classification for a discrete event until the gesture times out", () => {
    const { control } = setup();
    const mousewheelFunction = vi.fn();
    Object.assign(control, { mousewheelFunction });
    control.mousewheel(wheel({ deltaX: 20, deltaY: 12, timeStamp: 1000 }));
    control.mousewheel(wheel({ deltaMode: 1, deltaY: 3, timeStamp: 1016 }));
    expect(mousewheelFunction).not.toHaveBeenCalled();
    control.mousewheel(wheel({ deltaMode: 1, deltaY: 3, timeStamp: 1267 }));
    expect(mousewheelFunction).toHaveBeenCalledOnce();
  });
  it("keeps physical Ctrl + mouse wheel on the configured mouse path", () => {
    const { project, control } = setup();
    project.controller.pressingKeySet.add("control");
    const mousewheelFunction = vi.fn();
    Object.assign(control, { mousewheelFunction });
    control.mousewheel(wheel({ ctrlKey: true, deltaY: 120 }));
    expect(mousewheelFunction).toHaveBeenCalledOnce();
  });
  it("handles large initial pinch deltas directly without a residual zoom target", () => {
    const { camera, control } = setup();
    control.mousewheel(wheel({ ctrlKey: true, deltaY: 90 }));
    expect(camera.currentScale).toBeCloseTo(Math.exp(-0.9));
    expect(camera.targetScale).toBe(camera.currentScale);
  });
  it("pan cancels an outstanding wheel zoom and uses reduced sensitivity", () => {
    const { camera, control } = setup();
    control.mousewheel(wheel({ deltaX: 20, deltaY: 12 }));
    expect(camera.targetScale).toBe(1);
    expect(camera.location).toEqual(new Vector(5, 3));
  });
  it("does not switch a locked mouse gesture on a diagonal event", () => {
    const { camera, control } = setup();
    Object.assign(control, { wheelGesture: "mouse", lastWheelEventTime: 990 });
    control.mousewheel(wheel({ deltaX: 10, deltaY: 100 }));
    expect(camera.location).toEqual(Vector.getZero());
    expect(camera.targetScale).not.toBe(camera.currentScale);
    control.mousewheel(wheel({ deltaX: 10, deltaY: 100, timeStamp: 1251 }));
    expect(camera.location).toEqual(new Vector(2.5, 25));
    expect(camera.targetScale).toBe(camera.currentScale);
  });
});

describe("windows wheel device classification", () => {
  const captureEvents = (mode: "mouse" | "touchpad") => {
    const session = capture.sessions.find((item) => item.mode === mode);
    if (!session) throw new Error(`missing ${mode} capture session`);
    return session.events.map(([deltaX, deltaY, deltaMode, timeStamp]) => ({
      deltaX,
      deltaY,
      deltaMode,
      timeStamp,
    }));
  };

  it("zooms the captured fractional mouse wheel stream", () => {
    const { camera, control } = setup();
    const events = captureEvents("mouse");
    expect(events).toHaveLength(42);
    for (const event of events) {
      const previousTargetScale = camera.targetScale;
      control.mousewheel(wheel(event));
      expect(camera.location).toEqual(Vector.getZero());
      if (event.deltaY > 0) {
        expect(camera.targetScale).toBeLessThan(previousTargetScale);
      } else {
        expect(camera.targetScale).toBeGreaterThan(previousTargetScale);
      }
    }
  });

  it("pans the captured touchpad stream even when a fast event reaches 63", () => {
    const { camera, control } = setup();
    camera.currentScale = 1;
    camera.targetScale = 1;
    const events = captureEvents("touchpad");
    expect(events).toHaveLength(235);
    for (const event of events) {
      control.mousewheel(wheel(event));
      expect(camera.currentScale).toBe(1);
      expect(camera.targetScale).toBe(1);
    }
    expect(camera.location).not.toEqual(Vector.getZero());
  });

  it.each([
    { name: "fractional delta below 20", deltaX: 0, deltaY: 19.99, deltaMode: 0, mouse: false },
    { name: "fractional delta at 20", deltaX: 0, deltaY: 20.5, deltaMode: 0, mouse: true },
    { name: "integer delta below 80", deltaX: 0, deltaY: 79, deltaMode: 0, mouse: false },
    { name: "integer delta at 80", deltaX: 0, deltaY: 80, deltaMode: 0, mouse: true },
    { name: "fast touchpad peak", deltaX: 0, deltaY: 63, deltaMode: 0, mouse: false },
    { name: "small discrete wheel event", deltaX: 0, deltaY: 3, deltaMode: 1, mouse: true },
    { name: "diagonal touchpad event", deltaX: 10, deltaY: 100, deltaMode: 0, mouse: false },
    { name: "pure horizontal mouse wheel", deltaX: 100, deltaY: 0, deltaMode: 0, mouse: true },
  ])("classifies $name", ({ deltaX, deltaY, deltaMode, mouse }) => {
    const { camera, control } = setup();
    control.mousewheel(wheel({ deltaX, deltaY, deltaMode }));
    if (mouse) {
      expect(camera.location).toEqual(Vector.getZero());
      expect(camera.targetScale).not.toBe(camera.currentScale);
    } else {
      expect(camera.location).not.toEqual(Vector.getZero());
      expect(camera.targetScale).toBe(camera.currentScale);
    }
  });

  it("keeps a touchpad gesture locked even when a later event crosses the mouse threshold", () => {
    const { camera, control } = setup();
    camera.currentScale = 1;
    camera.targetScale = 1;
    control.mousewheel(wheel({ deltaY: 5, timeStamp: 1000 }));
    control.mousewheel(wheel({ deltaY: 100, timeStamp: 1016 }));
    expect(camera.targetScale).toBe(1);
    control.mousewheel(wheel({ deltaY: 100, timeStamp: 1267 }));
    expect(camera.targetScale).toBeLessThan(1);
  });

  it("keeps a mouse gesture locked through small events and direction reversals", () => {
    const { camera, control } = setup();
    control.mousewheel(wheel({ deltaY: 100, timeStamp: 1000 }));
    control.mousewheel(wheel({ deltaY: 5, timeStamp: 1016 }));
    control.mousewheel(wheel({ deltaY: -100, timeStamp: 1032 }));
    expect(camera.location).toEqual(Vector.getZero());
    expect(camera.targetScale).not.toBe(camera.currentScale);
  });

  it("forces mouse wheel handling regardless of the event shape", () => {
    Settings.windowsWheelDeviceMode = "mouse";
    const { camera, control } = setup();
    control.mousewheel(wheel({ deltaY: 5 }));
    expect(camera.location).toEqual(Vector.getZero());
    expect(camera.targetScale).not.toBe(camera.currentScale);
  });

  it("forces touchpad handling regardless of the event shape", () => {
    Settings.windowsWheelDeviceMode = "touchpad";
    const { camera, control } = setup();
    control.mousewheel(wheel({ deltaY: 100 }));
    expect(camera.location).not.toEqual(Vector.getZero());
    expect(camera.targetScale).toBe(camera.currentScale);
  });

  it("keeps physical Ctrl + wheel on the zoom path when touchpad handling is forced", () => {
    Settings.windowsWheelDeviceMode = "touchpad";
    const { camera, control, project } = setup();
    project.controller.pressingKeySet.add("control");
    control.mousewheel(wheel({ ctrlKey: true, deltaY: 100 }));
    expect(camera.location).toEqual(Vector.getZero());
    expect(camera.targetScale).not.toBe(camera.currentScale);
  });

  it("keeps physical Ctrl + wheel on the mouse path in auto mode even for small deltas", () => {
    const { camera, control, project } = setup();
    project.controller.pressingKeySet.add("control");
    control.mousewheel(wheel({ ctrlKey: true, deltaY: 5 }));
    expect(camera.location).toEqual(Vector.getZero());
    expect(camera.targetScale).not.toBe(camera.currentScale);
  });

  it("keeps pinch zoom independent from forced touchpad handling", () => {
    Settings.windowsWheelDeviceMode = "touchpad";
    const { camera, control } = setup();
    control.mousewheel(wheel({ ctrlKey: true, deltaY: -90 }));
    expect(camera.currentScale).toBeCloseTo(Math.exp(0.9));
    expect(camera.targetScale).toBe(camera.currentScale);
  });

  it("ignores touchpad-classified events when Windows touchpad support is disabled", () => {
    Settings.enableWindowsTouchPad = false;
    const { camera, control } = setup();
    control.mousewheel(wheel({ deltaY: 5 }));
    expect(camera.location).toEqual(Vector.getZero());
    expect(camera.targetScale).toBe(2);
  });

  it("uses raw DOM wheel deltas before canvas normalization", () => {
    const { camera, control } = setup();
    const element = new EventTarget() as unknown as HTMLCanvasElement;
    const input = new ControllerInput(element, (x, y) => new Vector(x / 10, y / 10), {
      down: vi.fn(),
      move: vi.fn(),
      up: vi.fn(),
      doubleClick: vi.fn(),
      mouseChord: vi.fn(),
      wheel: (event) => control.mousewheel(event),
      keydown: vi.fn(),
      keyup: vi.fn(),
      touchstart: vi.fn(),
      touchmove: vi.fn(),
      touchend: vi.fn(),
      cancel: vi.fn(),
    });
    const event = Object.assign(new Event("wheel", { cancelable: true }), {
      deltaMode: 0,
      deltaX: 0,
      deltaY: 33.33333206176758,
      clientX: 50,
      clientY: 50,
      ctrlKey: false,
    });
    element.dispatchEvent(event);
    expect(camera.location).toEqual(Vector.getZero());
    expect(camera.targetScale).not.toBe(camera.currentScale);
    input.dispose();
  });
});
