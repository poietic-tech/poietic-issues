# github-sync on K3s

The [GitHub sync](../../apps/github-sync/README.md) runs on the local K3s cluster (`ssh papa`, `sudo k3s kubectl`)
in the namespace `poietic-issues-sync`: one StatefulSet replica, a 1 Gi `local-path` volume for its SQLite state,
a non-root read-only container, and network policy that allows only DNS and public HTTPS out.

## Deploying

Merging a change to the sync, a package it bundles or its manifest deploys it
(`.github/workflows/github-sync.yml`). The job:

1. runs the sync's typecheck and tests;
2. builds the image and pushes it to `ghcr.io/poietic-tech/poietic-issues-github-sync`, tagged with the commit;
3. checks that the cluster can pull it, logs `kubectl diff`, applies `github-sync.yaml` with the image's exact
   digest, and waits for the rollout.

A run deploys the commit it tested. If the sync has changed on `main` since, the run stops instead of rolling back.
To deploy again without a change, run the workflow by hand on `main`. Pull requests build the image and check the manifest only.

The job stores no credential. GitHub gives it a short-lived identity token, and the cluster lets this repository
deploy to this one namespace. That access and the namespace are in poietic-dot-tech (`deploy/k3s/cluster/`), where
an administrator applies them. `cluster-ca.crt` is the cluster's public CA certificate, not a secret. It expires in
August 2036.

This repository is public, so the job's log is too: it shows pod status and events, never the sync's own log.

**A failed rollout** leaves the sync stopped, and Kubernetes does not replace a StatefulSet pod that never became
ready, even after a fix is deployed. Deploy the fix (or go back to the previous version), then delete the pod:

```sh
ssh papa sudo k3s kubectl -n poietic-issues-sync rollout undo statefulset/github-sync   # only to go back
ssh papa sudo k3s kubectl -n poietic-issues-sync delete pod github-sync-0
```

## First deployment

1. Set up the identity and the GitHub token ([apps/github-sync/README.md](../../apps/github-sync/README.md#identity-and-access)).
2. Put both tokens in Infisical (Poietic Dot Tech, `prod`, `/agents/github-sync`): `POIETIC_API_KEY` (the
   agent's `pat_` token) and `GITHUB_API_KEY` (the fine-grained GitHub token). Then copy them into the cluster; the values never touch disk or the
   terminal:

   ```sh
   deploy/k3s/set-secret.sh
   ```

   The namespace must exist first: install poietic-dot-tech's `deploy/k3s/cluster/`.

3. Run the workflow on `main`. The first run pushes the image as a private package and stops before touching the
   cluster. Make the package public once (organization → Packages → `poietic-issues-github-sync` → Package settings
   → Change visibility), then rerun it. The image holds only this repository's public code.

To rotate a token, update it in Infisical, run `set-secret.sh`, then
`ssh papa sudo k3s kubectl -n poietic-issues-sync rollout restart statefulset/github-sync`.

## Operating

```sh
ssh papa sudo k3s kubectl -n poietic-issues-sync logs statefulset/github-sync -f
ssh papa sudo k3s kubectl -n poietic-issues-sync get pods,pvc
poietic-tech bridge terminal show github-poietic-tech     # the issues-sync subscription's position and lag
poietic-tech bridge terminal show poietic-issues          # the github-sync notice subscription
```

- **A skipped event** (`*.event_skipped` in the logs) failed for a reason a retry would not fix. Fix the cause,
  then make any edit on either side: the next event carries the whole current state.
- **Tracker → GitHub is woken by notices** on `poietic-issues` (see the [sync's README](../../apps/github-sync/README.md)).
  Idle, it makes no tracker requests; `tracker.reconcile` in the logs marks the reads at start, after a notice
  outage of more than a minute, and every 6 hours. Not ready (`/readyz` 503) means the notice listener stopped
  (`bridge.stopped` for `poietic-issues`, for example `not_allowed` when the agent is not a reader) or the last
  tracker read failed (`tracker.retry`).
- **Lost volume:** the sync rebuilds its links from `poietic.github.url` on tracker issues when it starts with an
  empty store, and its tracker cursor starts at the newest event.
- **Replay from the bridge:** `poietic-tech bridge subscription reset <terminal> issues-sync --to <seq>` with the
  pod stopped. Replays are safe: events are applied against GitHub's current state, and creates are idempotent.
