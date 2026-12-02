// The values of the sandbox settings with no environment variable (M4 6.6,
// 6.9). The config and the executor read them here.

export const sandboxDefaults = {
  /** The memory of all sandboxes that run: 4 at the default limit. */
  memoryTotalMb: 8192,
  /** The days that the volume of a failed or cancelled run stays. */
  keepDays: 7,
  /**
   * The free disk that a new run with a workspace needs. The default disk
   * limit of one workspace is 4 GB, so a run at that limit fits.
   */
  minFreeDiskGb: 4,
}
