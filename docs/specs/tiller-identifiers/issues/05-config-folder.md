# Load agents from a config folder

Status: not started. The owner picked the config folder on 2026-12-23 (spec section 4.2).

Spec: [the tiller identifiers](../spec.md), section 4.3.

## What

1. The agents folder comes from an environment variable, else `$XDG_CONFIG_HOME/tiller/agents`, else `~/.config/tiller/agents`, on macOS and Linux. This takes the place of `agentsDirOf` in `platform/cli.ts:43`. Add the variable to `platform/config.ts` and `.env.example`.
2. A Bun runtime plugin, registered before `loadRegistry` imports an agent (`platform/registry.ts:339`), resolves `@jrnxf/tiller`, `@jrnxf/tiller/*` and `zod` to the files of the install.
3. The service and the CLI run with auto-install off.
4. The skills folder is `~/.config/tiller/skills` (or `$XDG_CONFIG_HOME/tiller/skills`), next to the agents folder.
5. `folderLabel` (`platform/http/routes/agents.ts:254`) shows a folder under the home folder with `~`.
6. `tiller test` runs `bun test` in the folder with the plugin as a preload. `tiller types` writes a `tsconfig.json` whose `paths` name the types of the install.
7. The examples drop the pin and set the folder in their scripts. `docs/agents.md` and `docs/host.md` describe the folder.
8. The PR of the owner's private project drops the pin, installs tiller on the host from the release file, and points the folder setting at its `agents/` folder.

## Why

No project pins the app, so a release needs no pin PR in the private project (spec section 4.2). Pi loads extensions this way and maps its own packages to its own copies.

## Acceptance check

- With an agents folder under a temporary home folder that has no `node_modules`, `tiller check` loads the starter agent, and `tiller test` passes its test.
- An agent that imports an unknown package fails to load with a clear error, and Bun installs nothing.
- A linked folder loads the same as a plain folder.
- `bun preflight` passes.

## Tests

1. "an agent in a folder with no node_modules cannot import the app"
2. "an unknown import in an agent is installed from npm"

## Dependencies

Issue 02 (the package name that the plugin maps). Lands with issues 01, 02, 03 and 06 before the tag `v0.1.0-pre.36`.
