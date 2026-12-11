import {PNG} from 'pngjs';
import {DesktopError} from './consent.js';
import type {Image, Packet} from './driver.js';

export interface Rect {x:number; y:number; width:number; height:number}
export interface ImageView {
  width:number; height:number; originX:number; originY:number;
  previewWidth:number; previewHeight:number; coordinateWidth:number; coordinateHeight:number;
}

export function windowImage(packet:Packet, crop?:Rect) {
  const d = packet.data, image = packet.image;
  if (!image || !['image/png','image/jpeg'].includes(image.mimeType) || image.data.length > 6*1024*1024 ||
    !d.cropped_to_window || [d.width,d.height,d.coordinate_width,d.coordinate_height].some(n => !Number.isSafeInteger(n) || n <= 0) ||
    d.width*d.height > 8_000_000) throw new DesktopError('invalid_target_image');
  const view:ImageView = {width:d.width,height:d.height,originX:0,originY:0,previewWidth:d.width,previewHeight:d.height,coordinateWidth:d.coordinate_width,coordinateHeight:d.coordinate_height};
  if (!crop) return {image, view};
  if (image.mimeType !== 'image/png' || crop.x < 0 || crop.y < 0 || crop.width < 1 || crop.height < 1 || crop.x+crop.width > d.width || crop.y+crop.height > d.height) throw new DesktopError('crop_outside_preview');
  const bytes = Buffer.from(image.data,'base64');
  if (bytes.length < 24 || bytes.readUInt32BE(16) !== d.width || bytes.readUInt32BE(20) !== d.height) throw new DesktopError('invalid_target_image');
  const decoded = PNG.sync.read(bytes);
  const clipped = new PNG({width:crop.width,height:crop.height});
  PNG.bitblt(decoded, clipped, crop.x, crop.y, crop.width, crop.height, 0, 0);
  const result:Image = {type:'image', mimeType:'image/png', data:PNG.sync.write(clipped).toString('base64')};
  return {image:result, view:{...view,width:crop.width,height:crop.height,originX:crop.x,originY:crop.y}};
}

export function windowPoint(view:ImageView, bounds:Rect, x:number, y:number) {
  if (bounds.width !== view.coordinateWidth || bounds.height !== view.coordinateHeight) throw new DesktopError('window_partially_visible');
  if (!Number.isInteger(x) || !Number.isInteger(y) || x < 0 || x >= view.width || y < 0 || y >= view.height) throw new DesktopError('point_outside_image');
  return {
    x:Math.floor((x+view.originX+0.5)*view.coordinateWidth/view.previewWidth),
    y:Math.floor((y+view.originY+0.5)*view.coordinateHeight/view.previewHeight),
  };
}
