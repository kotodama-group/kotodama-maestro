use framework "Foundation"
use framework "AppKit"
use scripting additions

property statusItem : missing value
property statePath : missing value

on run
    set bundle to current application's NSBundle's mainBundle()
    set statePath to bundle's bundlePath()'s stringByDeletingLastPathComponent()
    set iconImage to current application's NSImage's alloc()'s initWithContentsOfFile:(bundle's pathForResource:"applet" ofType:"icns")
    iconImage's setSize:{18, 18}
    set statusItem to current application's NSStatusBar's systemStatusBar()'s statusItemWithLength:-1
    statusItem's button()'s setImage:iconImage
    statusItem's button()'s setToolTip:"Kotodama Maestro"
    set trayMenu to current application's NSMenu's alloc()'s initWithTitle:"Kotodama Maestro"
    trayMenu's addItemWithTitle:"Kotodama Maestro" action:(missing value) keyEquivalent:""
    trayMenu's addItem:(current application's NSMenuItem's separatorItem())
    my addAction(trayMenu, "打开日志目录", "openLogs:")
    my addAction(trayMenu, "打开数据目录", "openData:")
    trayMenu's addItem:(current application's NSMenuItem's separatorItem())
    my addAction(trayMenu, "退出图标（网关继续运行）", "quitIcon:")
    statusItem's setMenu:trayMenu
end run

on addAction(trayMenu, labelText, handlerName)
    set entry to trayMenu's addItemWithTitle:labelText action:handlerName keyEquivalent:""
    entry's setTarget:me
end addAction

on openLogs:sender
    current application's NSWorkspace's sharedWorkspace()'s openURL:(current application's NSURL's fileURLWithPath:(statePath's stringByAppendingPathComponent:"logs"))
end openLogs:

on openData:sender
    current application's NSWorkspace's sharedWorkspace()'s openURL:(current application's NSURL's fileURLWithPath:statePath)
end openData:

on quitIcon:sender
    current application's NSApplication's sharedApplication()'s terminate:me
end quitIcon:

on idle
    if not (current application's NSFileManager's defaultManager()'s fileExistsAtPath:(current application's NSBundle's mainBundle()'s bundlePath())) then quit
    return 5
end idle
