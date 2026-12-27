[app]
title = A1 Lucky Spin
package.name = a1luckyspin
package.domain = com.a1
source.dir = .
source.include_exts = py,png,jpg,ttf,html,css,js,svg,woff2,woff
source.exclude_dirs = bin, .buildozer, __pycache__, .git, backups, backup_tmp
source.exclude_patterns = *.bak, *.log, lottery.db, *.db
version = 1.7.2

# --- Branding (EIVAN / A1) ---
icon.filename = %(source.dir)s/assets/brand/icon.png
icon.adaptive_foreground.filename = %(source.dir)s/assets/brand/icon-foreground.png
icon.adaptive_background.filename = %(source.dir)s/assets/brand/icon-background.png
presplash.filename = %(source.dir)s/assets/brand/presplash.png
presplash.color = #0B0D12

requirements = python3,kivy==2.3.0,pyjnius,android,sqlite3

orientation = all
fullscreen = 1
android.permissions = READ_EXTERNAL_STORAGE
android.allow_backup = False
android.archs = arm64-v8a, armeabi-v7a

android.api = 33
android.minapi = 24
android.ndk = 25b
android.accept_sdk_license = True
android.logcat_filters = *:S python:D

p4a.branch = v2024.01.21

[buildozer]
log_level = 2
warn_on_root = 1
