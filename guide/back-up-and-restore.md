# Back up and restore your projects

Your work saves to your computer as you go. A *backup* is a separate copy you can return to, for example after a mistake or a damaged file.

## What the app backs up for you

The app takes a backup every 4 hours while it is open and keeps the newest five. If the last one is more than 4 hours old, it takes one a few minutes after you open the app. Each backup holds all your projects.

> [!IMPORTANT]
> Automatic backups and **Backup now** leave out video. To back up video, use **Download Backup**.

## Take a backup yourself

1. Open ![](icons/settings.svg) **Settings** and find **Backup & Data**.
2. Select **Backup now**. The app keeps this backup with the automatic ones, so a newer one replaces it in time.
3. To keep a copy somewhere else, select **Download Backup**. It includes video while **Include video in the download** is ticked.

## Restore a backup

> [!WARNING]
> Restoring replaces everything in the app, in every project.

1. Open **Backup history** in **Backup & Data**.
2. Select **Restore** beside the backup you want.
3. Read the list of projects it holds.
4. Select **Restore**. The app saves a backup of your current data first.
5. Select **Reload Mixed Measures**.

To undo a restore, restore the backup named **Before a restore**.

For a backup you downloaded, select **Restore from a file**. The file can be up to 500 MB.

## Where backups are kept

Backups are on the same computer as your projects, in the app's own folder:

| Your computer | Folder |
|---|---|
| Windows | `%APPDATA%\Mixed Measures\backups` |
| Mac | `~/Library/Application Support/Mixed Measures/backups` |
| Linux | `~/.config/Mixed Measures/backups` |

On Windows, paste the path into the address bar of File Explorer. On a Mac, choose *Go › Go to Folder* in the Finder and paste it there.

You cannot change this folder in the app. To keep a backup on another disk, use **Download Backup** and save it there.

A backup opens only in the installation that made it. To take your work to another computer, see [Move a project to another computer](move-a-project.md).

---

Related: [Create a project and find your way around](find-your-way-around.md) · [Withdraw a participant](withdraw-a-participant.md)

*Checked on Mixed Measures 1.10.0, 29 December 2026, with the example project.*
