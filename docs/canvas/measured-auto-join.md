# Measured Auto Join (model XYZ)

Open **Canvas → Pipe Runs → Auto Join → Measured · XYZ**. Download the example format, replace its synthetic values with coordinates from the authoritative model, and load the JSON. The example is not a data source for a real drawing. Confirm the source and preview. Review the endpoint IDs, their three coordinates and the gap, check the intended rows, and record them. The tolerance defaults to 25 mm, is inclusive, and can be set from 0.01 to 25 mm. A batch is undoable. Download the review JSON before leaving Canvas; the panel is session-only, and the review is not stored in Save Project.

## Input, v1

Use UTF-8 JSON, at most 2 MiB and 20,000 points across runs and keep-outs. This is a narrow interchange format, not a native CAD importer. It accepts only model-space coordinates in one millimetre frame; convert other units/frames upstream, using the verified transform. Supply the complete reviewed region, including neighbors even if they are not intended join targets. Do not use the PDF projection, the app's rounded takeoff table or any fallback elevation.

```json
{
  "schema": "pdfhub-measured-joins-v1",
  "basis": "model-xyz",
  "units": "mm",
  "coordinateFrame": "Plant grid",
  "modelRevision": "R6",
  "runs": [
    {"id":"A","line":"P01","boreMm":80,"ends":["protected","open"],"points":[[25,0,0],[100,0,100]]},
    {"id":"B","line":"P01","boreMm":80,"ends":["open","protected"],"points":[[115,0,120],[190,0,220]]}
  ],
  "protectedPoints": []
}
```

- Each run ID is unique. The point order is the run's start to end, with full unrounded XYZ; explicit zero is valid but missing Z is not. Supply the physical bore in mm and the explicit line tag. End states, in start/end order, are `open`, `connected` or `protected`. If a run endpoint must not become a join candidate, mark it accordingly. Include fitting, support or other keep-out locations in `protectedPoints`; include their geometry in the corresponding runs where it could cross the proposed bridge.
- Example hand check: the open ports differ by (15, 0, 20) mm; the plan gap is 15 mm, but the Euclidean model gap is exactly 25 mm. A 24.999 mm tolerance must exclude this pair. In the app, a row only becomes ready if both ports are unused, uniquely paired, same line/bore, and point toward one another within 8°. Nearby other stations or a third segment through the bridge box hold the proposal rather than guessing. The box check is conservative, not a full interference check.
- The source file and existing PDF/Pipe Runs are never changed. The downloaded receipt includes the exact input-byte SHA-256, supplied model revision/frame, original XYZ for each approved pair, full calculated gap and threshold used for each batch. It is a proposed connection record, not model geometry, PCF, XML, engineering approval or model clash certification. Applying these connections in a native model requires a separate verified writer/adapter.
- **NTS · sheet** remains a different mode, capped at 6 sheet mm. Neither mode falls back to the other.
