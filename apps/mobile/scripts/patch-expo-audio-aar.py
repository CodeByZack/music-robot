#!/usr/bin/env python3
"""Allow expo-audio 59 (minCompileSdkMinor=1) on the SDK 58 android-37.0 toolchain.

This only rewrites AAR metadata; no audio code is patched. The upstream
AudioPlaylist header fix is in expo-audio 59 itself.
"""
from pathlib import Path
import glob
import shutil
import sys
import zipfile

root = Path(__file__).resolve().parents[2]
patterns = [
    str(root / 'node_modules/.pnpm/expo-audio@59.0.0_*/node_modules/expo-audio/local-maven-repo/expo/modules/audio/expo.modules.audio/59.0.0/*.aar'),
    str(root / 'apps/mobile/node_modules/expo-audio/local-maven-repo/expo/modules/audio/expo.modules.audio/59.0.0/*.aar'),
]
for pattern in patterns:
    for name in glob.glob(pattern):
        path = Path(name)
        with zipfile.ZipFile(path, 'r') as zin:
            entries = [(item, zin.read(item.filename)) for item in zin.infolist()]
        changed = False
        for item, data in entries:
            if item.filename.endswith('aar-metadata.properties') and b'minCompileMinorSdk=1' in data:
                data = data.replace(b'minCompileMinorSdk=1', b'minCompileMinorSdk=0')
                changed = True
                break
        if not changed:
            continue
        tmp = path.with_suffix('.aar.tmp')
        with zipfile.ZipFile(tmp, 'w', zipfile.ZIP_DEFLATED) as zout:
            for item, data in entries:
                if item.filename.endswith('aar-metadata.properties'):
                    data = data.replace(b'minCompileMinorSdk=1', b'minCompileMinorSdk=0')
                zout.writestr(item, data)
        shutil.move(tmp, path)
        print('patched expo-audio AAR metadata:', path)
