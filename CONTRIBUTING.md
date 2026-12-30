# Contributing to Postra

Thanks for taking the time. Bug reports and pull requests are welcome.

## Before you start

- For a bug, open an issue with the steps, what you expected and what happened.
- For a new feature or a new platform, open an issue first. We decide what
  goes into the product, and it saves you work if the answer is no.
- Security problems go through SECURITY.md, never a public issue.

## Running it locally

See "Development" in the README: Node.js 26.15, pnpm 10 and Docker.

## What a pull request needs

- One topic per pull request.
- A test that fails without your change and passes with it.
- `pnpm lint`, `pnpm typecheck` and `pnpm test` pass.
- No changes to `.github/workflows`, dependencies or `pnpm-lock.yaml`
  unless the issue agreed them.
- A description that says what changed and why.

## How we review

Checks on a pull request from a fork start after a maintainer has looked at
it. We read every change before it is merged, because `main` is what runs
at app.postra.co.uk. We may ask for changes or decline; we will say why.

## Licence

Postra is licensed under AGPL-3.0. By opening a pull request you agree that
your contribution is licensed under the same licence, and you confirm that
you have the right to submit it.

## Conduct

Be respectful. We remove comments that attack people.

The Postra team
