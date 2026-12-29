"""Two real Wayland windows for repeatable dynamic backdrop comparisons."""
import cairo
import gi

gi.require_version('Gtk', '4.0')
gi.require_version('Gdk', '4.0')
from gi.repository import Gdk, Gio, Gtk


class Scene(Gtk.Application):
    def do_activate(self):
        self.settings = Gio.Settings.new('org.gnome.shell.extensions.blur-my-shell')
        css = Gtk.CssProvider()
        css.load_from_data(b'window.glass { background: rgba(0,0,0,0.06); }')
        Gtk.StyleContext.add_provider_for_display(
            Gdk.Display.get_default(), css, Gtk.STYLE_PROVIDER_PRIORITY_APPLICATION)

        self.background = Gtk.ApplicationWindow(application=self, title='Kawase | Background')
        self.area = Gtk.DrawingArea()
        self.area.set_draw_func(self.draw)
        self.local = True
        self.patch = Gtk.DrawingArea(halign=Gtk.Align.CENTER, valign=Gtk.Align.CENTER,
                                     content_width=240, content_height=144)
        self.patch.set_draw_func(self.draw_patch)
        overlay = Gtk.Overlay(child=self.area)
        overlay.add_overlay(self.patch)
        self.background.set_child(overlay)
        self.background.maximize()
        self.background.present()

        self.glass = Gtk.ApplicationWindow(application=self, title='Kawase Lab',
                                           transient_for=self.background,
                                           default_width=880, default_height=540)
        self.glass.add_css_class('glass')
        header = Gtk.HeaderBar()
        self.label = Gtk.Label()
        header.set_title_widget(self.label)
        self.glass.set_titlebar(header)
        self.glass.connect('close-request', lambda *_: self.quit())
        self.background.connect('close-request', lambda *_: self.quit())
        for name in ('mode', 'limit', 'capture', 'cache', 'damage'):
            self.settings.connect('changed::dynamic-kawase-' + name, self.update_label)
        self.tick_id = 0
        self.offset = 0
        motion = Gio.SimpleAction.new('motion', None)
        motion.connect('activate', lambda *_: self.toggle())
        self.add_action(motion)
        size = Gio.SimpleAction.new('size', None)
        size.connect('activate', lambda *_: self.toggle_size())
        self.add_action(size)
        region = Gio.SimpleAction.new('region', None)
        region.connect('activate', lambda *_: self.toggle_region())
        self.add_action(region)
        self.toggle()
        for window in (self.glass, self.background):
            keys = Gtk.EventControllerKey()
            keys.connect('key-pressed', self.on_key)
            window.add_controller(keys)
        # Mutter centers a transient on the parent's first configured size.
        self.background.add_tick_callback(self.show_glass)

    def show_glass(self, window, clock):
        if window.get_width() <= 1 or window.get_height() <= 1:
            return True
        self.glass.maximize()
        self.glass.present()
        return False

    def toggle_size(self):
        if self.glass.is_maximized():
            self.glass.unmaximize()
        else:
            self.glass.maximize()

    def update_label(self, *_):
        mode = self.settings.get_string('dynamic-kawase-mode')
        action = 'Pause' if self.tick_id else 'Resume'
        limited = self.settings.get_boolean('dynamic-kawase-limit')
        rate = '30 FPS' if limited else 'Uncapped'
        capture = limited and self.settings.get_boolean('dynamic-kawase-capture')
        cache = limited and self.settings.get_boolean('dynamic-kawase-cache')
        enabled = self.settings.get_boolean('dynamic-kawase-damage')
        damage = 'Partial' if enabled and mode == 'asymmetric' and capture and cache else 'Full'
        scene = 'Local' if self.local else 'Global'
        self.label.set_text(
            f'{mode.capitalize()}  ·  D {damage}  ·  L {scene}  ·  F {rate}'
            f'  ·  B Capture {"30 FPS" if capture else "Uncapped"}'
            f'  ·  C Cache {"on" if cache else "off"}  ·  Space {action}')

    def toggle_region(self):
        self.local = not self.local
        self.patch.set_visible(self.local)
        self.area.queue_draw()
        self.update_label()

    def on_key(self, controller, key, code, state):
        if Gdk.KEY_1 <= key <= Gdk.KEY_3:
            mode = ('original', 'asymmetric', 'single-pass')[key - Gdk.KEY_1]
            self.settings.set_string('dynamic-kawase-mode', mode)
        elif Gdk.keyval_to_lower(key) == Gdk.KEY_m:
            self.toggle_size()
        elif Gdk.keyval_to_lower(key) == Gdk.KEY_l:
            self.toggle_region()
        elif Gdk.keyval_to_lower(key) in (Gdk.KEY_f, Gdk.KEY_b, Gdk.KEY_c, Gdk.KEY_d):
            option = {Gdk.KEY_f: 'limit', Gdk.KEY_b: 'capture', Gdk.KEY_c: 'cache',
                      Gdk.KEY_d: 'damage'}[Gdk.keyval_to_lower(key)]
            key_name = 'dynamic-kawase-' + option
            self.settings.set_boolean(key_name, not self.settings.get_boolean(key_name))
        elif key == Gdk.KEY_space:
            self.toggle()
        else:
            return False
        return True

    def toggle(self):
        if self.tick_id:
            self.area.remove_tick_callback(self.tick_id)
            self.tick_id = 0
            self.offset = 0
            (self.patch if self.local else self.area).queue_draw()
        else:
            self.tick_id = self.area.add_tick_callback(self.tick)
        self.update_label()

    def tick(self, area, clock):
        self.offset = clock.get_frame_time() / 10000 % 240
        (self.patch if self.local else area).queue_draw()
        return True

    def draw_patch(self, area, cr, width, height):
        cr.set_source_rgb(0.03, 0.04, 0.14)
        cr.paint()
        cr.set_source_rgb(1, 0.85, 0.18)
        for x in (self.offset, self.offset - width):
            cr.rectangle(x, 0, 80, height)
        cr.fill()

    def draw(self, area, cr, width, height):
        gradient = cairo.LinearGradient(0, 0, width, height)
        gradient.add_color_stop_rgb(0, 0.04, 0.08, 0.2)
        gradient.add_color_stop_rgb(0.5, 0.24, 0.42, 0.95)
        gradient.add_color_stop_rgb(1, 0.97, 0.45, 0.32)
        cr.set_source(gradient)
        cr.paint()
        cr.translate(0 if self.local else self.offset, 0)
        for x in range(-240, width, 240):
            cr.set_source_rgb(1, 0.8, 0.2)
            cr.arc(x, height * 0.32, 65, 0, 6.284)
            cr.fill()
            cr.set_source_rgb(0, 0, 0)
            cr.rectangle(x, height * 0.54, 120, 75)
            cr.fill()
            cr.set_source_rgb(1, 1, 1)
            cr.rectangle(x + 120, height * 0.54, 120, 75)
            cr.fill()
            cr.set_font_size(34)
            cr.move_to(x, height * 0.78)
            cr.show_text('Kawase 81')


Scene(application_id='org.example.KawaseScene').run()
