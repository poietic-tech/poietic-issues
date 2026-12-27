# github-sync on K3s

The [GitHub sync](../../apps/github-sync/README.md) runs on the local K3s cluster (`ssh papa`, `sudo k3s kubectl`)
in the namespace `poietic-issues-sync`: one StatefulSet replica, a 1 Gi `local-path` volume for its SQLite state,
a non-root read-only container, and network policy that allows only DNS and public HTTPS out.

## First deployment

1. Set up the identity and the GitHub token ([apps/github-sync/README.md](../../apps/github-sync/README.md#identity-and-access)).
2. Put both tokens in Infisical (Poietic Dot Tech, `prod`, `/agents/github-sync`): `POIETIC_API_KEY` (the
   agent's `pat_` token) and `GITHUB_API_KEY` (the fine-grained GitHub token). Then copy them into the cluster; the values never touch disk or the
   terminal:

   ```sh
   deploy/k3s/set-secret.sh
   ```

   The namespace must exist first: install poietic-dot-tech's `deploy/k3s/cluster/`.

3. Build, import and roll out (from a clean tree; the image is tagged with the commit):

   ```sh
   deploy/k3s/deploy.sh
   ```

Every later deployment is step 3 again. To rotate a token, update it in Infisical, run `set-secret.sh`, then
`ssh papa sudo k3s kubectl -n poietic-issues-sync rollout restart statefulset/github-sync`.

## A failed rollout

It leaves the sync stopped, and Kubernetes does not replace a StatefulSet pod that never became ready, even after a
fix is deployed. Deploy the fix (or go back to the previous version), then delete the pod:

```sh
ssh papa sudo k3s kubectl -n poietic-issues-sync rollout undo statefulset/github-sync   # only to go back
ssh papa sudo k3s kubectl -n poietic-issues-sync delete pod github-sync-0
```

K3s removes unused images when the disk fills up. If the pod then reports `ErrImageNeverPull`, check out the commit
in the image tag and run `deploy.sh` from there: it builds and imports that version again.

## After the tracker is restored

A restored tracker numbers its events from where the backup ended. The sync's saved cursor is then ahead of it, so the
sync silently skips new tracker changes until the numbers catch up. Its links can also name tracker issues that no
longer exist. So start it with an empty store, which it rebuilds (see "Lost volume" below). This follows from the
code; nobody has practised it yet.

1. Stop the sync, before the tracker moves if you can:

   ```sh
   ssh big-pappa sudo k3s kubectl -n poietic-issues-sync scale statefulset/github-sync --replicas=0
   ssh big-pappa sudo k3s kubectl -n poietic-issues-sync wait --for=delete pod/github-sync-0 --timeout=60s
   ```

2. Once the restored tracker is up, move the store aside:

   ```sh
   ssh big-pappa 'sudo sh -c "cd /var/lib/rancher/k3s/storage/*_poietic-issues-sync_state-github-sync-0 && mkdir before-restore && mv sync.db* before-restore/"'
   ```

3. To bring back what GitHub sent since the backup, replay it from the bridge (below) while the sync is stopped. The
   empty store has no comment links, so a replayed edit to a comment the tracker already has can add a duplicate, or
   be refused and leave the old text. Check edited comments afterwards.

4. Start it. The log must show `store.rebuilt`, then `tracker.cursor_started`:

   ```sh
   ssh big-pappa sudo k3s kubectl -n poietic-issues-sync scale statefulset/github-sync --replicas=1
   ssh big-pappa sudo k3s kubectl -n poietic-issues-sync logs statefulset/github-sync -f
   ```

The cursor starts at the newest event, so tracker changes made between step 2 and step 4 are not sent to GitHub. Keep
that short. To send an issue's fields later, edit it again; a comment has to be posted again. For lack of comment links,
later edits and deletions of older comments may not reach the other side.
Delete `before-restore` once the sync works.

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
