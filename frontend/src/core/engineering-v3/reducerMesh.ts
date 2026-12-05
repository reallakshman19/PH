import type {CadExtrudedMesh3D,Point3D} from '../cad-3d/types';
import {computeMeshMetrics,computeSmoothVertexNormals} from '../cad-3d/meshGeometryUtils';
const sub=(a:Point3D,b:Point3D):Point3D=>({x:a.x-b.x,y:a.y-b.y,z:a.z-b.z});
const cross=(a:Point3D,b:Point3D):Point3D=>({x:a.y*b.z-a.z*b.y,y:a.z*b.x-a.x*b.z,z:a.x*b.y-a.y*b.x});
const unit=(a:Point3D):Point3D=>{const n=Math.hypot(a.x,a.y,a.z);return {x:a.x/n,y:a.y/n,z:a.z/n};};
/** Closed concentric transition mesh, with independently specified end radii.
 * A solid preview is explicit when either inner radius is missing. No nominal bore lookup. */
export function buildReducerMesh(id:string,a:Point3D,b:Point3D,r0:number,r1:number,i0=0,i1=0,radialSegments=32):CadExtrudedMesh3D{
  const n=Math.max(8,Math.floor(radialSegments)),axis=unit(sub(b,a));
  const u=unit(cross(Math.abs(axis.z)<.9?{x:0,y:0,z:1}:{x:0,y:1,z:0},axis)),v=cross(axis,u);
  const vertices:number[]=[],indices:number[]=[];
  const ring=(p:Point3D,r:number)=>{
    const start=vertices.length/3;
    for(let j=0;j<n;j++){
      const t=j*2*Math.PI/n,c=Math.cos(t)*r,s=Math.sin(t)*r;
      vertices.push(p.x+c*u.x+s*v.x,p.y+c*u.y+s*v.y,p.z+c*u.z+s*v.z);
    }
    return start;
  };
  const side=(a:number,b:number,flip=false)=>{
    for(let j=0;j<n;j++){
      const k=(j+1)%n;
      if(flip)indices.push(a+j,b+k,a+k,a+j,b+j,b+k);
      else indices.push(a+j,a+k,b+k,a+j,b+k,b+j);
    }
  };
  const A=ring(a,r0),B=ring(b,r1);side(A,B);
  if(i0>0&&i1>0&&i0<r0&&i1<r1){
    const C=ring(a,i0),D=ring(b,i1);side(C,D,true);
    // End annuli. Winding points outwards at both ends.
    for(let j=0;j<n;j++){
      const k=(j+1)%n;
      indices.push(A+j,C+k,A+k,A+j,C+j,C+k,B+j,B+k,D+k,B+j,D+k,D+j);
    }
  }else{
    const ca=vertices.length/3;vertices.push(a.x,a.y,a.z);
    const cb=vertices.length/3;vertices.push(b.x,b.y,b.z);
    for(let j=0;j<n;j++){const k=(j+1)%n;indices.push(ca,A+k,A+j,cb,B+j,B+k);}
  }
  const vtx=new Float32Array(vertices),idx=new Uint32Array(indices),metrics=computeMeshMetrics(vtx,idx);
  return {id,vertices:vtx,indices:idx,normals:computeSmoothVertexNormals(vtx,idx),vertexCount:vtx.length/3,triangleCount:idx.length/3,...metrics};
}
