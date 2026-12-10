import type { AcroFormFieldDescriptor, AcroFormFieldValue } from './types';

type Values = Record<string, AcroFormFieldValue>;
type FormRevision = {
  fields: readonly AcroFormFieldDescriptor[];
  sourceValues: Values;
  initialValues: Values;
  values: Values;
};

export function formValuesEqual(a: AcroFormFieldValue | undefined, b: AcroFormFieldValue | undefined): boolean {
  if (Array.isArray(a) || Array.isArray(b)) {
    return Array.isArray(a) && Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]);
  }
  return a === b;
}
const clone = (value: AcroFormFieldValue): AcroFormFieldValue => Array.isArray(value) ? [...value] : value;

/** A name alone is not authority. Compare field and at least one surviving
 * indirect widget, plus the value schema, within an independently owned session.
 * Geometry and page numbers may legitimately change during crop/reorder. */
function samePhysicalField(a: AcroFormFieldDescriptor, b: AcroFormFieldDescriptor): boolean {
  return Boolean(a.sourceRef && a.sourceRef === b.sourceRef
    && a.name === b.name && a.kind === b.kind && a.readOnly === b.readOnly && !b.readOnly
    && a.multiline === b.multiline && a.maxLength === b.maxLength
    && JSON.stringify(a.options) === JSON.stringify(b.options)
    && a.widgets.some(widget => widget.sourceRef && b.widgets.some(next => next.sourceRef === widget.sourceRef)));
}

/** The PDF value is authoritative when it changed independently. Preserve the
 * user's current and last disk-receipt values only for compatible source fields. */
export function reconcileFormRevision(fields: readonly AcroFormFieldDescriptor[], previous?: FormRevision) {
  const sourceValues: Values = Object.fromEntries(fields.map(field => [field.name, clone(field.value)]));
  const initialValues: Values = { ...sourceValues };
  const values: Values = { ...sourceValues };
  const carried = new Set<string>();
  if (previous) {
    const priorByName = new Map(previous.fields.map(field => [field.name, field]));
    const counts = new Map<string, number>();
    const priorCounts = new Map<string, number>();
    for (const field of previous.fields) priorCounts.set(field.name, (priorCounts.get(field.name) ?? 0) + 1);
    for (const field of fields) counts.set(field.name, (counts.get(field.name) ?? 0) + 1);
    for (const field of fields) {
      const name = field.name, prior = priorByName.get(name);
      if (!prior || counts.get(name) !== 1 || priorCounts.get(name) !== 1
        || !samePhysicalField(prior, field)) continue;
      const current = previous.values[name], receipt = previous.initialValues[name];
      if (current === undefined || receipt === undefined) continue;
      // A native revision may materialize the last verified disk receipt,
      // while a newer unsaved user draft must remain independent of it.
      if (!formValuesEqual(field.value, previous.sourceValues[name])
        && !formValuesEqual(field.value, current) && !formValuesEqual(field.value, receipt)) continue;
      values[name] = clone(current);
      initialValues[name] = clone(receipt);
      carried.add(name);
    }
  }
  const conflicts = previous ? Object.keys(previous.values).filter(name => !carried.has(name)
    && (!formValuesEqual(previous.values[name], previous.sourceValues[name])
      || !formValuesEqual(previous.initialValues[name], previous.sourceValues[name]))) : [];
  return { sourceValues, initialValues, values, conflicts,
    dirtyFieldNames: Object.keys(values).filter(name => !formValuesEqual(values[name], initialValues[name])) };
}
