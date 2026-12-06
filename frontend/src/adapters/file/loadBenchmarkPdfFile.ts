/** Load the bundled synthetic benchmark on demand; never access user documents. */
export async function loadBenchmarkPdfFile(signal: AbortSignal): Promise<File> {
  const response = await fetch(`${import.meta.env.BASE_URL}benchmarks/docplane-benchmark-r01.pdf`, { signal });
  if (!response.ok) {
    throw new Error(`Could not fetch the benchmark PDF (HTTP ${response.status}). Try again.`);
  }
  const bytes = await response.blob();
  return new File([bytes], 'DocPlane Benchmark R01.pdf', { type: 'application/pdf' });
}
