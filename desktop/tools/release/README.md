# Publishing desktop updates

The [candidate workflow](../../../.github/workflows/desktop-candidate.yml) builds the signed, notarized Apple Silicon release and unsigned Windows x64 release. It puts the installers, blockmaps, update manifests and `release-files.json` in a single draft. [Promotion](../../../.github/workflows/desktop-promotion.yml) serves the published files through the existing `https://stillbird.app/updates/electron/` feed.

## Set up the production environment

Create a GitHub environment named `desktop-production` with a deployment rule for the **main branch only**. Keep these secrets separate from the `mac-desktop-signing` environment.

| Secret | Value |
| --- | --- |
| `R2_ACCOUNT_ID` | Cloudflare account that owns the download bucket |
| `R2_BUCKET` | Bucket bound to the site's `DOWNLOADS` |
| `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` | Dedicated S3 credentials with Object Read & Write restricted to that bucket |

Only the final step receives these secrets. The release event uses the repository token to dispatch the same workflow on `main`. All code and dependencies come from `main`. The tag must point to a commit on that branch. No separate repository token is required.

Publish new region packs and bird models before publishing any release that references them.

## Release

1. Raise the stable version in the Electron package and lockfile above the highest version ever served. Merge into `main`.
2. Review the completed draft, test the installers and enter release notes. Choose **Publish release** to create the `desktop-vX.Y.Z` tag. Drafts and prereleases never switch the feed.
3. Check the **Promote desktop release** run on `main`. It verifies the tag, release inventory, updater checksums, region packs and decompressed models. It checks each object in R2 and over HTTPS before conditionally replacing `updates/electron/current.json`. The website and both update manifests follow that pointer.

## Retry or roll back

Run **Promote desktop release** manually on `main`. Enter the published tag to retry. An interrupted upload can resume with identical files and notes. Changed content needs a new version.

For rollback, choose a previously promoted release from this repository and enter the expected active version in `rollback_from`, for example tag `desktop-v0.1.8` and active version `0.1.9`. This only switches the pointer after verifying the existing objects. Keep all versioned objects and published assets intact. After rollback the next release must still exceed the previous high.

## Offline checks

From the repository root, after installing Electron dependencies, run these commands.

```sh
python3 -m unittest discover -s desktop/tools/release
node --test desktop/apps/electron/scripts/*.test.mjs
```
