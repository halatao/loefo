import {z} from 'zod';

const alternative = z.object({
  id:z.string().regex(/^[A-Za-z0-9_-]{1,64}$/),
  text:z.string().trim().min(1).max(200),
  role:z.string().trim().min(1).max(80).optional(),
  match:z.enum(['exact','contains']).optional(),
}).strict();

export const clickExpectation = z.object({
  anyOf:z.array(alternative).min(1).max(8),
  waitMs:z.number().int().min(0).max(3000).optional(),
}).strict().refine(e=>new Set(e.anyOf.map(item=>item.id)).size===e.anyOf.length, 'Duplicate expectation ID');
export type ClickExpectation = z.infer<typeof clickExpectation>;

interface AccessibleElement {
  index:number;
  parentIndex?:number;
  role:string;
  name?:string;
  text?:string;
  value?:string|number;
  states?:string[];
}

function normalized(value:string) {
  return value.normalize('NFC').replace(/\s+/gu,' ').trim().toLowerCase();
}

function readableElements(elements:AccessibleElement[]) {
  const byIndex=new Map(elements.map(element=>[element.index,element]));
  const hasShowing=elements.some(element=>element.states?.includes('showing'));
  return elements.filter(element=>{
    if(element.states?.includes('protected') || /password|protected/i.test(element.role)) return false;
    if(!hasShowing) return true;
    if(!element.states?.includes('showing')) return false;
    // Firefox exposes preloaded documents in the same window as the displayed page.
    const visited=new Set<number>();
    let node:AccessibleElement|undefined=element;
    while(node) {
      if(visited.has(node.index)) return false;
      visited.add(node.index);
      if(/^document(?:[ _-]|$)/i.test(node.role) && !node.states?.includes('showing')) return false;
      node=node.parentIndex===undefined?undefined:byIndex.get(node.parentIndex);
    }
    return true;
  });
}

export function matchExpectation(expect:ClickExpectation, elements:AccessibleElement[], available:boolean, truncated:boolean) {
  const matches:{id:string;index:number;role:string;field:'name'|'text'|'value';value:string}[]=[];
  if(available) {
    const readable=readableElements(elements);
    for(const alternative of expect.anyOf) {
      const literal=normalized(alternative.text);
      const role=alternative.role && normalized(alternative.role);
      for(const element of readable) {
        if(role && role!==normalized(element.role)) continue;
        const field=(['name','text','value'] as const).find(field=>{
          const value=element[field];
          if(value===undefined) return false;
          const content=normalized(String(value));
          return alternative.match==='contains' ? content.includes(literal) : content===literal;
        });
        if(field) {
          matches.push({id:alternative.id,index:element.index,role:element.role,field,value:String(element[field])});
          break;
        }
      }
    }
  }
  let status:'matched'|'ambiguous'|'not_found'|'incomplete'|'unavailable';
  if(matches.length>1) status='ambiguous';
  else if(matches.length) status='matched';
  else if(!available) status='unavailable';
  else status=truncated?'incomplete':'not_found';
  return {status,matches};
}
