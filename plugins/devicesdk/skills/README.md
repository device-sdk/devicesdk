# Skill source

Edit the skills here. Each skill is a directory with a `SKILL.md` whose
frontmatter has a single-line `name:` and `description:`.

The website build mirrors only `SKILL.md` and an optional `references/`
directory into `apps/website/static/.well-known/agent-skills/`. Any other file
stays private to the plugin. Do not put secrets, credentials, logs, fixtures or
unpublished notes in `SKILL.md` or `references/`; both are published.

The public mirror is generated and gitignored. Do not edit it by hand.
