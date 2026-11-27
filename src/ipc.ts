import { invoke } from "@tauri-apps/api/core";
import { listen, emit, type UnlistenFn } from "@tauri-apps/api/event";
import type { AppEvents, Commands } from "./types";

/** Typed wrapper over Tauri commands. See Commands in types.ts. */
export function call<K extends keyof Commands>(cmd: K, args: Commands[K][0]): Promise<Commands[K][1]> {
  return invoke<Commands[K][1]>(cmd, args as Record<string, unknown>);
}

export function onEvent<K extends keyof AppEvents>(name: K, cb: (payload: AppEvents[K]) => void): Promise<UnlistenFn> {
  return listen<AppEvents[K]>(name, (e) => cb(e.payload));
}

export function emitEvent<K extends keyof AppEvents>(name: K, payload: AppEvents[K]): Promise<void> {
  return emit(name, payload);
}

/** True when running inside Tauri (false in a plain browser during `vite` dev). */
export const inTauri = typeof window !== "undefined" && "__TAURI_INTERNALS__" in window;
