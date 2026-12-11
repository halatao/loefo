import random
import sys
from pathlib import Path

import gi
gi.require_version("Gtk", "3.0")
from gi.repository import Gdk, GdkPixbuf, GLib, Gtk

mode, directory = sys.argv[1:]
work = Path(directory)
GLib.set_prgname(f"loefo-qa-{mode}")
window = Gtk.Window(title=f"Loefo QA {mode}")
window.set_decorated(False)
if mode == "editor":
    view = Gtk.TextView()
    view.get_accessible().set_name("Document")
    window.add(view)
    window.set_default_size(360, 240)

    def save(widget, event):
        if event.state & Gdk.ModifierType.CONTROL_MASK and event.keyval == Gdk.KEY_s:
            buffer = view.get_buffer()
            work.joinpath("document.txt").write_text(buffer.get_text(*buffer.get_bounds(), False), encoding="utf-8")
            return True
        return False

    window.connect("key-press-event", save)
else:
    width, height = 780, 530
    image = Gtk.DrawingArea()
    image.set_size_request(width, height)
    pixels = random.Random(13).randbytes(width * height * 3)
    buf = GdkPixbuf.Pixbuf.new_from_bytes(GLib.Bytes.new(pixels), GdkPixbuf.Colorspace.RGB, False, 8, width, height, width * 3)

    def draw(widget, ctx):
        Gdk.cairo_set_source_pixbuf(ctx, buf, 0, 0)
        ctx.paint()
        ctx.set_source_rgb(0, 1, 0)
        ctx.rectangle(190, 150, 90, 90)
        ctx.fill()

    def click(widget, event):
        work.joinpath("clicked.txt").write_text("hit" if 190 <= event.x < 280 and 150 <= event.y < 240 else "miss")

    image.connect("draw", draw)
    image.add_events(Gdk.EventMask.BUTTON_PRESS_MASK)
    image.connect("button-press-event", click)
    window.add(image)

window.connect("destroy", Gtk.main_quit)
window.show_all()
Gtk.main()
