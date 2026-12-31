---

## virtool: minor

Add pages for sequencing runs and instruments

Click **Samples** in the main navigation bar, then **Runs** in the sidebar, to
see the sequencing runs that Virtool found in your read files. A run shows its
instrument, flowcell, technician, and the samples that you can read. Click
**Set me as technician** to become the technician of a run that has none, or
edit the run to choose someone. If you can't be the technician, the run names
the groups whose members can. If a run has samples that you can't read, it shows
how many. Filter the list by instrument, or by user to see the runs that they are
the technician of.

If groups own the instrument, only their members, the current technician, and
administrators can change the technician of its runs. The technician must be a
member of one of the groups. Anyone can rename a run.

A run also shows how many of its files no sample uses yet. Click
**Create samples** to see only those files on the sample **Files** page.

The **Instruments** page, also in the **Samples** sidebar, lists each
instrument. Click its number of runs to see only those runs. You can change its
name and model. Administrators can also choose the groups that own it. Only
members of those groups can create samples from its files or be the technician
of its runs. An instrument with no groups is open to everyone.

On the sample **Files** page, turn on **Group by run** to see the files of each
run in their own table. The page also says which files you can't create samples
from, and why.

A sample now links to its run. When you create a sample, the read files are
grouped by run.
