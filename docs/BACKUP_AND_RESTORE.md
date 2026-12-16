# RRE Tally: backing up and restoring your companies

## The short version

1. Open RRE Tally and press the green **Backup** button next to the company name.
2. Press **Create backup…** and save the file on a USB drive or another disk.
3. If anything ever goes wrong, press **Backup**, then **Restore from a backup file…**, and choose that file.

A backup that is only on this computer is lost if the disk fails, the computer is stolen or Windows is reinstalled. **Keep at least one copy somewhere else.**

## Where to find it

The Backup & Restore screen opens from:

- the green **Backup** button next to the company name
- **Backup & Restore** on the dashboard
- **⇄ Companies** › **Backup & Restore companies…**
- **Data** (Alt+Y) › **Company Backup & Restore…**

## Making a backup

1. Choose the company. It does not have to be the one that is open.
2. If you want, tick **Protect this backup with a password**.
3. Press **Create backup…** and choose where to save it.
4. Wait for **Backup created and verified**. It shows the file name, date, time and size.

The file is named like `RRE_Backup_ABC_Traders_2026-12-16_1100.zip`.

### What is in the file

One company, and only that company:

- company profile, settings, F11 Features and F12 Configure
- groups, ledgers and opening balances
- every voucher and invoice, bill-wise allocations, GST details
- stock items, units, godowns and the inventory module's data, including batches and uploaded files
- quotations
- documents attached to vouchers
- the company's user accounts (passwords are stored only as hashes)

Log files, temporary files and other companies are not included.

### Passwords

A password-protected backup is encrypted with AES-256. The password is not stored anywhere and **cannot be recovered**. If you forget it, that backup cannot be opened.

Automatic backups are not password-protected.

## Restoring

1. Open Backup & Restore. Either press **Restore** beside a backup in the list, or press **Restore from a backup file…** and choose a file.
2. The file is checked. If it is damaged or incomplete, it is refused and nothing changes.
3. Check the **company name** and the **date the backup was taken**.
4. Choose where it goes: over the same company, or **as a new company**.
5. If it replaces a company that has entries, read the warning and tick **I understand**.
6. Press **Restore**. When it has finished, press **Open** and check your Day Book and reports.

Before a company is replaced, RRE Tally backs it up as it is now. That backup appears in the list as **Safety (before a restore)**, so a restore can be undone by restoring that one.

A backup of one company cannot be restored over a different company that has data in it.

## Automatic backups

Open Backup & Restore and expand **Configure automatic backup**.

| Option | On by default |
|---|---|
| When a company is closed, or the program is closed | Yes |
| Every 30 minutes while there are new entries | Yes |
| Every hour while there are new entries | No |
| Once a day | No |
| Before an application update | Yes |
| Before a database update | Yes |
| Before a company reset or repair | Yes |

Automatic backups are kept in `C:\Users\<your name>\RRE Tally Backups\`, in a folder per company. You can change the folder, and you can set a second folder (a USB drive, external SSD, another disk or a network folder) that every automatic backup is also copied to. If that drive is not connected, the screen shows a warning and the backup on this computer is still made.

By default RRE Tally keeps one automatic backup for each of the last **7 days**, **4 weeks** and **3 months**, and removes the ones in between. Manual backups are never removed automatically, and neither is the only valid backup of a company.

## Moving to another computer

1. On the old computer, make a backup of each company and copy the files to a USB drive.
2. On the new computer, install RRE Tally (the same version or a newer one).
3. Open Backup & Restore › **Restore from a backup file…** and choose a file.
4. Restore it into the new, empty company, or **as a new company**. Repeat for each file.

A backup made by a newer version of RRE Tally cannot be restored into an older one. Update RRE Tally first.

## If something goes wrong

**The computer crashed or the power went.** Open RRE Tally. It checks every company and tells you the result. Everything that had been saved is there. A voucher that was still being typed and had not been saved cannot be recovered.

**RRE Tally says the books are damaged or missing.** It offers to restore the latest backup of that company. Press **Restore the latest backup**. A damaged file is renamed to end in `.damaged-<date>` and kept; it is not deleted.

**I deleted something by mistake.** Restore the latest backup from before the mistake. Entries made after that backup will not be in it, so make a note of them first.

**I reinstalled or repaired RRE Tally.** Nothing to do. Your companies are stored separately from the program, in `%APPDATA%\TallyPrimeGold\data`, and the installer does not touch them.

**I reinstalled Windows.** A Windows reinstall can erase everything on the C: drive, including both the companies and the automatic backups kept there. Restore from the copy on your USB drive or other disk.

## Older snapshots

Snapshots made with the Data menu, and the `pre-update` copies made by earlier versions, appear in the same list and can be restored. They contain the accounting database only, not the inventory module's data; restoring one leaves the inventory data as it is.

## Cloud database installations

This screen is for companies stored on the computer. An installation connected to a PostgreSQL (cloud) database keeps using the cloud backups in the Data menu.

## The Data menu (Repair, Migrate, All Exceptions)

The menu bar across the top of RRE Tally has **Y: Data** (or press Alt+Y):

- **Backup & Restore**: the screen described above.
- **Split (year-end closing)**: checks the year and prepares opening-balance files for the next one.
- **Repair**: takes a backup of the open company, checks its database and rebuilds its indexes. It never deletes or changes a voucher or ledger.
- **Migrate**: brings in a company from an older RRE Tally or another computer. Choose that company's `company.db`; you see what is in it before it is added. The file you choose is not modified.
- **All Exceptions**: lists vouchers that do not balance, voucher numbers used twice and entries with a missing ledger. It only reads.
- **Configuration**: when automatic backups are taken and where they are kept.
