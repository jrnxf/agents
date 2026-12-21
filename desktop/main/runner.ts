// startRunner() of the preload: "Start the runner" and "Install the runner"
// of the runner banners (spec 5.5). In issue 03 it only logs. Issue 15 makes
// it call `start()` of runner issue 07 (`launchctl enable`, then `ensure()`).

import { type Feature } from "./feature"

export const runnerFeature: Feature = {
  name: "runner",
  handlers: {
    startRunner: () => {
      console.log("[runner] the window asked to start the runner")
    },
  },
}
