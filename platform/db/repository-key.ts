/**
 * The key of a repository in a table: its owner/name in lowercase, as
 * GitHub names are not case-sensitive.
 */
export const repositoryKey = (repository: string) => repository.toLowerCase()
