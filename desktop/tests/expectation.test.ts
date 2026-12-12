import assert from 'node:assert/strict';
import test from 'node:test';
import {clickExpectation,matchExpectation} from '../src/expectation.js';

const expect=clickExpectation.parse({anyOf:[
  {id:'detail',role:'heading',text:'Detail poptávky'},
  {id:'login',text:'Přihlásit',match:'contains'},
]});

test('literal observations return evidence from the matching role and signal competing alternatives',()=>{
  const elements=[
    {index:1,role:'push button',name:'Detail poptávky'},
    {index:2,role:'heading',name:'  DETAIL\nPOPTÁVKY '},
    {index:3,role:'link',text:'Přihlásit se'},
  ];
  assert.deepEqual(matchExpectation(expect,elements.slice(0,1),true,false),{status:'not_found',matches:[]});
  const both=matchExpectation(expect,elements,true,false);
  assert.equal(both.status,'ambiguous');
  assert.deepEqual(both.matches.map(m=>[m.id,m.index,m.field]),[['detail',2,'name'],['login',3,'text']]);
});

test('a protected node or truncated observation cannot establish an absent outcome',()=>{
  const elements=[{index:1,role:'text',name:'Přihlásit',value:'Přihlásit',states:['protected']}];
  assert.deepEqual(matchExpectation(expect,elements,true,true),{status:'incomplete',matches:[]});
  assert.deepEqual(matchExpectation(expect,elements,false,false),{status:'unavailable',matches:[]});
});

test('a hidden or preloaded tab cannot supply the visible post-click heading',()=>{
  const elements=[
    {index:0,role:'frame',states:['showing']},
    {index:1,parentIndex:0,role:'document web',states:['showing']},
    {index:2,parentIndex:0,role:'document web'},
    {index:3,parentIndex:1,role:'heading',name:'Detail poptávky',states:['showing']},
    {index:4,parentIndex:2,role:'heading',name:'Přihlásit se',states:['showing']},
    {index:5,parentIndex:1,role:'link',name:'Přihlásit se'},
  ];
  assert.deepEqual(matchExpectation(expect,elements,true,false).matches.map(m=>m.id),['detail']);
});

test('the click contract rejects empty or duplicate alternatives and excessive waits before input',()=>{
  assert.equal(clickExpectation.safeParse({anyOf:[]}).success,false);
  assert.equal(clickExpectation.safeParse({anyOf:[expect.anyOf[0],expect.anyOf[0]]}).success,false);
  assert.equal(clickExpectation.safeParse({...expect,waitMs:9999}).success,false);
});
