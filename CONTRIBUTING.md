# Contributing to Seedseek Core

A good first change is a small, reproducible example. Try a thin contour that disappears when downsampled, a translucent edge or two candidates with tied scores.

## Get started

1. Fork the repository and clone your fork.
2. Create a branch from the latest `main` with `git switch -c fix-contour`.
3. Use Node.js 24. Everything in the default test suite runs offline with no installation step.

```sh
node --test core.test.mjs
node example.mjs
```

The synthetic example should select seed `5` with `10000` basis points. For real terrain, follow the optional [Cubiomes build instructions](README.md#try-real-terrain-optional). Keep generated binaries and dependency checkouts out of your commit.

## Choose a test

| Area | What to include |
| --- | --- |
| Tracing | Generate small RGBA fixtures in code. Check the foreground, transparent pixels and borders at both resolutions. |
| Seed search | Give the signed decimal start seed, count and center. Cover ties, negative seeds and range boundaries. |
| CPU or WebGPU performance | Compare the same input and batch size before and after. Report the runtime, peak memory if available and any score differences. Verify the CPU reference and ties across batches. |

Keep score changes explicit. Determinism matters because participants compare results across devices. If your proposal changes how winners are chosen, describe an input where the old and new results differ. Use generated fixtures and keep private photos, credentials, logs and participant data out of commits and issues.

## Open a pull request

- Target `main` and keep the change focused. Include the problem, the proposed behavior and a regression test.
- GitHub Actions checks the tests and the synthetic example on pull requests. GitHub may ask a maintainer to allow a first contribution from a fork to run. The hosted test runner does not exercise physical GPU hardware. Include local GPU results if you change a shader.
- The repository owner reviews changes before merging. New code may need another review. Merging this repository does not deploy the Seedseek website.
- Contributions are accepted under the [MIT license](LICENSE). Submit only work you have permission to share.

For a security issue, follow [SECURITY.md](SECURITY.md) and use private reporting.
