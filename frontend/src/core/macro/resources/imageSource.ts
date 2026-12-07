/** Shared binary signature detection for image picking and PDF execution. */
export function detectWorkflowImageMime(bytes:Uint8Array):'image/png'|'image/jpeg'|null {
  if(bytes.length>=8&&[137,80,78,71,13,10,26,10].every((value,i)=>bytes[i]===value))return 'image/png';
  if(bytes.length>=3&&bytes[0]===255&&bytes[1]===216&&bytes[2]===255)return 'image/jpeg';
  return null;
}
