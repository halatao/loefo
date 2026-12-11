declare const __LOEFO_BUILD__: {version:string;fingerprint:string;contractVersion:number};
/** Source tests deliberately cannot attest an installed bundle. */
export const buildInfo=typeof __LOEFO_BUILD__==='undefined'
  ?{version:'source',fingerprint:'unbundled',contractVersion:2}
  :__LOEFO_BUILD__;
