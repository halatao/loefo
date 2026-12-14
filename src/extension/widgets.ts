import {ancestor,visible} from './semantic.js';

/** An ARIA combobox may use a transparent/off-screen input inside its visible shell. */
export function ownedCombobox(el:Element):HTMLInputElement|undefined{
  if(el.matches('input,select,textarea,button,a,[role]'))return;
  const controls=Array.from(el.children).filter(child=>child.matches('input,[tabindex],button,select,textarea,a[href],[role]'));
  if(controls.length!==1||!(controls[0] instanceof HTMLInputElement))return;
  const input=controls[0];
  if(input.getAttribute('role')!=='combobox'||input.type==='password'||!input.getAttribute('aria-controls')||!input.getAttribute('aria-labelledby')&&!input.getAttribute('aria-label')||!visible(el)||visible(input))return;
  return input;
}

const terminalHelperSelector='.xterm-helpers > textarea.xterm-helper-textarea';
const inaccessibleTerminal='[hidden],[inert],[aria-hidden="true"],[data-private],[data-sensitive]';
export type TerminalWidget={input:HTMLTextAreaElement;screen:HTMLElement};

export function terminalHelperOwner(el:Element):Element|null {
  return el.matches(terminalHelperSelector)?el.closest('.xterm'):null;
}

/** xterm draws its terminal separately from the textarea receiving keyboard events. */
export function ownedTerminal(el:Element):TerminalWidget|undefined {
  if(!(el instanceof HTMLElement)||!el.matches('.xterm')||!visible(el)||ancestor(el,inaccessibleTerminal))return;
  const inputs=Array.from(el.querySelectorAll<HTMLTextAreaElement>(terminalHelperSelector))
    .filter(input=>terminalHelperOwner(input)===el);
  if(inputs.length!==1)return;
  const [input]=inputs;
  const screen=input.parentElement?.parentElement;
  if(!(screen instanceof HTMLElement)||!screen.matches('.xterm-screen')||!visible(screen))return;
  if(input.form||input.tabIndex<0||ancestor(input,inaccessibleTerminal)||
    input.matches('[autocomplete~="current-password"],[autocomplete~="new-password"],[autocomplete~="one-time-code"]')||
    !input.getAttribute('aria-label')?.trim()&&!input.getAttribute('aria-labelledby')?.trim())return;
  for(let current:Element|null=input;current&&current!==el;current=current.parentElement){
    const style=getComputedStyle(current);
    if(style.display==='none'||style.visibility!=='visible')return;
  }
  return {input,screen};
}
