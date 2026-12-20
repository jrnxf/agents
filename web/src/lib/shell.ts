// The desktop shell (desktop/). In the shell, the preload puts one object on
// `window`, with the calls of desktop/contract.ts. In a browser it is absent,
// so each caller checks it first.

import { SHELL_GLOBAL, type ShellApi } from "../../../desktop/contract"

export const shell: ShellApi | undefined =
  typeof window === "undefined"
    ? undefined
    : (window as unknown as Record<string, ShellApi | undefined>)[SHELL_GLOBAL]

// The title bar is hidden in the shell, so index.css makes room for the
// traffic lights and marks the drag area under this attribute.
if (shell) document.documentElement.dataset.shell = ""
