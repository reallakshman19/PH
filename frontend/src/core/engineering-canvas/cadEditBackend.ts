import type {CadPathEdit} from '../cad-geometry/cadProjectCodec';
import type {CadEditTransaction} from '../cad-modeling/cadProjectEditsStore';
/** The native editor uses the same commands for legacy CAD and V3 documents. */
export interface CadEditIntent {
  kind:'copy'|'split'|'join'|'offset'|'fillet'|'chamfer';
  sources:readonly string[];
}
export interface CadEditBackend {
  edits:readonly CadPathEdit[];
  getEdits():readonly CadPathEdit[];
  execute(commands:CadEditTransaction,intent?:CadEditIntent):void;
  step(direction:'undo'|'redo'):void;
  isProjectedRoute?:(id:string)=>boolean;
  initialSelection?:readonly string[];
  onSelection?:(ids:readonly string[])=>void;
  canUndo:boolean;
  canRedo:boolean;
}
