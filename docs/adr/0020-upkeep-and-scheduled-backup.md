# ADR-0020: Upkeep is a setting run by the scheduled pass, and the first is a scheduled backup

- Status: accepted
- Date: 2026-11-27

## Context

The roadmap has work that runs on a schedule but is not a playlist: a backup
of the account, snapshots, enrichment, a digest. The 2026-11-02 plan made each a
new kind of job. A job (ADR-0007) is a playlist everywhere in `src/jobs`: it
has a target playlist, a source, a mode, a copy it owns, suggestions and a
state per playlist. A backup has none of these, and every place that handles a
job would need a case for a thing that is not one. Meanwhile `export --account`
already writes a lossless backup that `import --account` restores, but only
when someone remembers to run it.

## Decision

- **Upkeep is a setting with a schedule, not a job kind.** Each piece of
  upkeep is a singleton: its settings are a section of `settings.json` (here
  `backup`, beside the never-list and `notify`, with the same rules of ADR-0018:
  owner-only, written under the lock, an unusable file never overwritten, bad
  values dropped when read and reported). The scheduled pass runs it after the
  jobs and the links (`runUpkeep`, `src/backup/upkeep.ts`), and what it last did
  and when it is next due is kept in `upkeep-state.json` (owner-only, written
  atomically), keyed by the piece (`backup`). `Job` stays a playlist job.
- **The settings.** A folder (an absolute path), how many files to keep per
  service (14 by default, 1 to 365) and a schedule, every day (04:00 by
  default) or every week, with the weekday and time. They are set with
  `crosstune backup set`, or in Settings under *Your data*; `backup off` and
  the page's Turn off remove the section and the state, and leave the files
  that were written. `backup now` and the page's Back up now run it at once,
  whatever the schedule, and save its state the way a scheduled run does.
- **Whole files only.** A backup is the lossless file `export --account`
  writes (now with each playlist's description and visibility, which
  `import --account` restores). A service whose reading fails part way writes
  no file: the content is built in memory, written to a temporary name,
  synced and renamed, mode 0600. The folder is made 0700 if it is missing, but
  never its parents: a folder on a disk that is not mounted fails ("The
  folder's parent does not exist") instead of filling the mount point. A
  backup only reads the services.
- **The user's own playlists; the followed ones by name.** A service lists
  playlists the user follows as well as owns, and Spotify does not let their
  songs be read, so reading them failed the whole service. Given the signed-in
  user, a backup reads only the playlists that are the user's (no owner given,
  the user, or collaborative) and lists the others under `followed` by id and
  name; a restore leaves them out and counts them. `export --account` and the
  page's export pass the user too; a caller that does not know it reads every
  playlist, as before.
- **A file names its account; one folder per account of a service.** A backup
  made knowing the user holds `account: { id }` (the service-tagged user id,
  nothing else). When the newest file of a service names another account, that
  service fails ("This folder holds another <Label> account's backups; choose
  another folder for this account.") and nothing is written or removed, so two
  accounts' files are never compared, replaced or rotated together. A file
  without an account (written before this), or a run that does not know the
  user, counts as the same account. Adding the account makes the first backup
  after this change differ from an older newest file, once.
- **Sameness ignores the timestamp.** A backup whose content, apart from
  `exportedAt`, equals the newest file of that service is not written
  ("nothing changed since the last backup"), so a quiet account does not fill
  the folder. One file per service per day, `crosstune-<service>-YYYY-MM-DD.json`
  by the UTC date: a second backup that differs, on the same day, replaces
  that day's file.
- **Rotation is by this feature's own pattern, and keeps the file just
  written.** After a file is written the folder is listed and, of the files
  named by that exact pattern for that service, the file just written ranks
  first, then those dated before it, newest first, then those dated after it
  (a clock that ran ahead, a file put there by hand), newest first; all beyond
  `keep` are removed. So a file dated in the future can never make the new one
  go while the outcome says it was written. Nothing else in the folder is
  touched, and files of another service are never counted. Older files go only
  when a new one is written, so turning the keep count down removes nothing
  until then. A file that cannot be removed does not fail the backup.
- **A partial outcome counts as a success for scheduling.** Every service with
  a saved sign-in is backed up, one after another, and one failing does not stop
  the others. A backup in which some services were written and some failed is
  `partial`: the next run is scheduled as after a success, since retrying every
  few minutes would only repeat the services that did work, and the failed
  service is told in the outcome. Only a backup in which every service failed
  (or none could be connected) is `failed`.
- **A failure is retried with the jobs' back-off and told, after two in a row,
  as one standing notice.** A failed backup is due again by the back-off jobs
  use (`retryAt`, counted in `failures` in the state). The state also counts
  each service's failures in a row (`serviceFailures`), since a service that
  fails while the others work leaves the run `partial`. Through notifications
  (ADR-0019) the backup is one notice of the failures group while it lasts, as
  a failing playlist is, not a message at each retry: once the whole backup has
  failed twice running, or else naming the services whose own backup has
  failed twice running. One failure is not told, since it may be a passing
  blip that the retry or the next run clears.
- **A failed save of the state backs off for 15 minutes within one process.**
  If the backup ran but `upkeep-state.json` could not be written, the next
  pass would find the backup due again and run it every minute under `serve`.
  So the ticker remembers (in memory, for the life of the process) not to try
  again for 15 minutes from when the run ended, and says so as a warning; a
  run that throws is left alone the same way. A new process starts without
  that memory; the backup is then due again, and writes nothing if nothing
  changed. An unreadable `settings.json` is warned of once while it stays
  unreadable ("Backup skipped: ..."), not at every pass; a warning about
  something that went wrong after the backup ran says so ("Backup ran, but
  ...").
- **One backup at a time per process, and the state as it is when it ends.**
  The scheduled run and the page's Back up now share one flag: a scheduled
  run that finds a backup running skips that tick, and Back up now is refused
  with 409. Both read the settings and the state again just before saving, so
  a backup turned off while it ran stays off and its state is not written
  back. A new schedule moves the stored next run to it, or keeps a retry that
  comes sooner.
- **A scheduled backup cannot fail a pass, and holds it only for its own
  work.** `runUpkeep` never throws and does nothing in a pass that found the
  lock `busy`; a dry run (`run-due --dry-run`) does not go through the
  scheduled pass at all. The export runs inside the pass, so under `serve` a
  long export holds that pass's notification, and the next tick, until it
  ends. With no backup set up nothing is read or written beyond
  `settings.json`, and no state file is made. The page's Back up now takes no
  jobs lock, since it reads the services and writes only its own files.
- **Missed while the computer was off, it runs at the next pass.** A run is due
  when its `nextRunAt` has passed, so the next scheduled pass after the time
  runs it, once.
- **The folder is not a secret, and is shown as text.** It can hold a user
  name, so messages made by the model do not repeat it; the page and `backup`
  show it, since it is the user's own setting.

## Consequences

- A backup is as old as the last pass that ran: a computer that is off, or a
  pass that is not run, makes none, and the state says when the last one did.
- A backup holds what a service's API gives. A track a service has withdrawn is
  in it only by its id and names, and cannot be restored as that track. It does
  not hold when each favourite was added (so a restore cannot put back that
  order), covers, whether a playlist is collaborative, or Spotify's visibility
  (which its reads do not tell: Spotify playlists restore private).
- The files are plain JSON, not encrypted, with private playlists' names and
  descriptions and the account's id: a folder a sync service copies sends them
  off the computer.
- It is not a history of snapshots: it keeps the newest `keep` files, at most
  one a day, and there is no restore to a date (the roadmap's C1 is separate).
- Backing up crosstune's own files (jobs, links, settings) is not part of it.
- Later upkeep (snapshots, a digest) adds a section and a key in
  `upkeep-state.json` and a step in `runUpkeep`, not a job kind.
