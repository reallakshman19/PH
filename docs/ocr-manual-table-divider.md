# Manual OCR table divider

Use this when a selected OCR Area contains two separate ruled tables:

1. Select the complete area with both tables and all their printed borders.
2. Choose **Ruled table draft (experimental)** and click **Read structure draft**.
3. Open **Split with a manual divider**. Choose horizontal or vertical and click the source image or adjust **Divider position** with the keyboard.
4. Place the line in the blank space separating the two grids, then click **Read both sections**. Inspect each cell against its source before using its reading.

The line partitions the selected raster; it does not draw a new table border or change the PDF. The worker refuses a line through printed ink or too close to an edge. Each side is evaluated independently; an incomplete grid produces no guessed cells. Coordinates in both sections remain in the original selected crop's pixel space. This is a review-only workflow: the section previews do not save or export anything. Use the ordinary single-table tool if you want its unverified review JSON.

This version supports one straight horizontal or vertical split between separately bordered grids. A continuous table with a merged heading, a shared curved boundary, or no clean gutter may still be refused. Recognition of formulas is not verified by the geometry check.
