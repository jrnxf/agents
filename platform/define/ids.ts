// Kept free of imports so config can use it without loading the define code.
export const agentIdPattern = /^[a-z0-9]+(?:-[a-z0-9]+)*$/

/** A skill name of the Agent Skills format: 1 to 64 of a-z, 0-9 and `-`. */
export const skillNamePattern = /^[a-z0-9-]{1,64}$/
