// The limits of findings (findings spec 5.10). They are guesses with no data
// behind them, so each one is a constant here and a later change is cheap.
// This file has no import, so the web UI can use it too.
export const findingLimits = {
  /** The kind: kebab-case. */
  kindChars: 40,
  /** Room for a test path and its name. */
  signatureChars: 200,
  /** One line in the list and in a push. */
  titleChars: 120,
  /** A note of a sighting, not a log. */
  detailChars: 500,
  /** Why the state changed, such as "Ticket #301". */
  noteChars: 200,
  /** A URL of a sighting, or the link of a finding. */
  urlChars: 2000,
  /**
   * Open findings of one kind and one repository. Stops a model that makes a
   * new signature for each run from filling the table.
   */
  openPerKindAndRepository: 200,
  /** The newest sightings in the input of a trigger run. */
  triggerSightings: 20,
} as const
