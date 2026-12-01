# pi-deny

A [Pi](https://pi.dev) extension that applies a repository path policy to Pi's file tools and
shell commands.

## Install

```sh
pi install npm:pi-deny
```

## Policy source

The first of these files that exists at the repository root is the complete policy:

1. `.agent-deny`, including an empty file
2. `.gitignore`
3. Built-in defaults covering secrets, credentials, keys, dependency folders, and build output

Rules use gitignore syntax: `*`, `**`, `?`, character classes, root anchoring with `/`, comments,
and last-match-wins `!` exceptions. A directory rule covers everything below it. The policy is
reread at every tool call and added to the system prompt each turn.

## Enforcement

- `read`, `write`, `edit`, and `ls` calls on a denied path are blocked.
- `grep` and `find` calls are checked against the directory they search.
- Shell inspection runs in `advisory` mode by default: commands with literal denied paths,
  redirects, and simple `cd` chains are blocked. `off` turns shell inspection off.
- The repository-root `.agent-deny` is readable and locked against agent writes, including `@` and
  `file://` paths, symlinked working directories, and shell writes through redirects, `tee`, `mv`,
  `cp`, `ln`, `rsync`, `sed -i`, `perl -i`, and `git rm`, `mv`, `checkout`, `restore`, `reset`, and
  `clean`.

Shell inspection matches literal paths in the command text. For kernel-level enforcement, run Pi
inside an OS sandbox alongside this policy.

## Commands and flags

| Command or flag                          | Effect                                         |
| ---------------------------------------- | ---------------------------------------------- |
| `/agent-deny` or `/agent-deny status`    | Shows the active source, rules, and shell mode |
| `/agent-deny reload`                     | Rereads the policy                             |
| `/agent-deny check PATH`                 | Shows the decision and matching rule for a path |
| `/agent-deny mode advisory\|off`         | Sets the shell mode for the session            |
| `--agent-deny-shell advisory\|off`       | Sets the shell mode at startup                 |

## Development

Requires Node.js 22.19 or later, pnpm 12.18.0, pre-commit 4.7.0, and unstale.

```sh
pnpm install
pre-commit install
pnpm run check
```

`pnpm run check` runs the policy check, Biome, and the TypeScript compiler. `pre-commit run
--all-files` runs those plus gitleaks, actionlint, markdownlint, and the unstale advisory check.

## Release

Pushing a `vX.Y.Z` tag that matches `package.json` and points at a commit on `main` publishes the
package to npm with provenance through npm trusted publishing. The repository is registered as the
package's trusted publisher on npmjs.com before the first tag.

## License

[AGPL-3.0-only](LICENSE)
