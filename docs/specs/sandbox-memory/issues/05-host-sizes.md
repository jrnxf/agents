# The host sizes

Status: not built here.
The issue changes the host setup repository, which this repository does not hold, so no pull request here shows it. `docs/host.md` still lists a default of 8192 for `SANDBOX_MEMORY_TOTAL_MB`. Check the host setup repository.

Wave 1. Spec: [sandbox memory](../spec.md). Repository: the host setup repository, not this one.

## What

1. Raise the memory of the guest of the service from 12288 MB to 16384 MB. Rewrite the comment next to it.
2. Add a plain role variable for the sandbox pool, 12288 MB.
3. Write it as `SANDBOX_MEMORY_TOTAL_MB` through the managed env keys of the role.

The pool is not a secret. It does not go in the vault.

## Why

The owner's target is 3 builder runs of 4 GiB, in a pool of 12 GiB, on a guest of 16 GiB (an owner decision, spec section 3). The host sets no pool today, so the default of 8192 MB holds (spec section 2). The physical host has room: 12.4 GiB used of 32 GiB, with an alert at about 24.9 GiB (spec section 2).

## Acceptance check

- The diff sets the guest memory to 16384.
- The env file that the role writes holds `SANDBOX_MEMORY_TOTAL_MB=12288`.
- The vault does not change.

## Tests

None. The deploy of the owner proves it.

## Dependencies

None to merge. The owner deploys it.
