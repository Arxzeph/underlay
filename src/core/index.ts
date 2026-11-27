import type { CoreModule } from "../types";
import { createCore as createCoreImpl } from "./core";
import { createMirrorCore as createMirrorCoreImpl } from "./mirror-core";
import { createDemoCore as createDemoCoreImpl } from "./demo-core";

/** Real Spotify + LRCLIB core (widget window). */
export const createCore: CoreModule["createCore"] = createCoreImpl;
/** Settings-window preview mirroring the widget's core. */
export const createMirrorCore: CoreModule["createMirrorCore"] = createMirrorCoreImpl;
/** Built-in looping sample song. */
export const createDemoCore: CoreModule["createDemoCore"] = createDemoCoreImpl;
