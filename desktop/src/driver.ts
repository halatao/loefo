import {Client} from '@modelcontextprotocol/client';
import {StdioClientTransport} from '@modelcontextprotocol/client/stdio';
import {fileURLToPath} from 'node:url';
import {DesktopError} from './consent.js';

export interface Image {type:'image'; mimeType:string; data:string}
export interface Packet {data: Record<string,any>; image?: Image}
export interface Driver {
  call(name:string, args:Record<string,unknown>): Promise<Packet>;
  close(): void;
}
/** The helper's MCP tool was never called, so no desktop input could have been sent. */
export class DriverBeforeSendError extends DesktopError {}

export class RustDriver implements Driver {
  private client = new Client({name:'loefo-desktop-driver', version:'1'});
  private transport: StdioClientTransport;
  private connected?: Promise<void>;
  private closed = false;

  constructor(){
    const env: Record<string,string> = {};
    for (const key of ['PATH','HOME','USER','LANG','LC_ALL','DISPLAY','XAUTHORITY','DBUS_SESSION_BUS_ADDRESS','XDG_RUNTIME_DIR','XDG_SESSION_TYPE','XDG_CURRENT_DESKTOP','XDG_SESSION_ID','AT_SPI_BUS_ADDRESS','NO_AT_BRIDGE']) {
      if (process.env[key] !== undefined) env[key] = process.env[key]!;
    }
    this.transport = new StdioClientTransport({command:fileURLToPath(new URL('../bin/computer-use-linux',import.meta.url)), args:['mcp'], env, stderr:'ignore', maxBufferSize:8*1024*1024});
  }

  async call(name:string, args:Record<string,unknown>): Promise<Packet> {
    if (this.closed) throw new DriverBeforeSendError('driver_disconnected');
    let callingTool = false;
    try {
      this.connected ??= this.client.connect(this.transport).then(() => {
        const version = this.client.getServerVersion();
        if (version?.name !== 'computer-use-linux' || version.version !== '0.7.68') throw new DesktopError('driver_version_mismatch');
      });
      await this.connected;
      if (this.closed) throw new DesktopError('driver_disconnected');
      callingTool = true;
      const reply = await this.client.callTool({name, arguments:args}, {timeout:20_000});
      if (reply.isError) throw new DesktopError('driver_rejected_request');
      const text = reply.content.find(item => item.type === 'text');
      const data = reply.structuredContent ?? (text && JSON.parse(text.text));
      if (!data || typeof data !== 'object' || Array.isArray(data)) throw new DesktopError('invalid_driver_response');
      if (data.ok === false || data.error) throw new DesktopError('driver_rejected_request');
      const image = reply.content.find(item => item.type === 'image');
      return {data, image};
    } catch (error) {
      if (!callingTool) {
        this.close();
        throw new DriverBeforeSendError(error instanceof DesktopError ? error.code : 'driver_unavailable');
      }
      if (error instanceof DesktopError) throw error;
      this.close();
      throw new DesktopError('driver_unavailable');
    }
  }

  close() {
    if (this.closed) return;
    this.closed = true;
    const pid = this.transport.pid;
    if (pid) { try { process.kill(pid,'SIGTERM'); } catch { /* Already exited. */ } }
    void this.client.close().catch(() => {});
  }
}
