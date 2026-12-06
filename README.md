# rosteroni.com

Marketing site for the hosted Rosteroni solution. Astro, static output to `dist/`, published to
Cloudflare Pages by GitHub Actions.

## Local development

```bash
npm ci
npm run dev
npm run build   # stamps dist/VERSION; uses PUBLIC_SITE_VERSION or package.json
```

## Releases

- Pull requests deploy a preview to Cloudflare Pages and comment the URL on the PR.
- Pushes to `main` deploy the production site.
- Versions are computed by release-please used as a calculator only: no release PR, no changelog in
  the tree, tags are the version record.
- On `main`, when the commits since the last `vX.Y.Z` tag warrant a release, the workflow tags that
  commit `vX.Y.Z`, force-moves `vX.Y` and `vX`, and publishes a GitHub Release with the zipped site.
- PR titles must be conventional and are used as the squash commit subject.
- `feat`, `fix`, `perf`, `revert` release. `docs`, `chore`, `ci`, `test`, `build`, `style`,
  `refactor` do not. Under `0.x`, `feat!:` / `BREAKING CHANGE:` bumps minor; `feat:` and `fix:` both
  bump patch.

## Cloudflare setup (one-time, org level)

1. Create an API token with Account → Cloudflare Pages → Edit.
2. Store it as the organization secret `CLOUDFLARE_API_TOKEN`, visible to `rosteroni.com` and `docs`.
3. Store the account ID as the organization secret or variable `CLOUDFLARE_ACCOUNT_ID`.
4. Create the Pages project `rosteroni-com` (Direct Upload, production branch `main`).
5. Attach the `rosteroni.com` custom domain.
