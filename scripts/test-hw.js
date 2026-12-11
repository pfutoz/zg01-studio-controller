'use strict';

const fs = require('fs');
const path = require('path');
const { YsusbTransport } = require('../src/main/ysusb-transport');
const { parseZgPresetFile } = require('../src/main/zgpreset-parser');

// 1. Test .zgpreset parser against Yamaha factory presets if present
const presetDir = 'C:\\Program Files\\Yamaha\\ZG\\Presets';
if (fs.existsSync(presetDir)) {
  const walk = (dir) => {
    let out = [];
    for (const ent of fs.readdirSync(dir, { withFileTypes: true })) {
      const full = path.join(dir, ent.name);
      if (ent.isDirectory()) out = out.concat(walk(full));
      else if (ent.name.endsWith('.zgpreset')) out.push(full);
    }
    return out;
  };
  const files = walk(presetDir);
  console.log(`Found ${files.length} factory .zgpreset files.`);
  let ok = 0;
  for (const f of files.slice(0, 5)) {
    try {
      const p = parseZgPresetFile(f);
      console.log(`  [OK] ${path.basename(f)} -> block="${p.blockLabel}", name="${p.displayName}", params=${p.params.length}`);
      ok++;
    } catch (e) {
      console.log(`  [ERR] ${path.basename(f)} -> ${e.message}`);
    }
  }
}

// 2. Test live hardware connection via ysusb_w10_64.sys
const transport = new YsusbTransport();
let meterCount = 0;
let stateCount = 0;

transport.on('status', (s) => console.log('STATUS:', JSON.stringify(s)));
transport.on('error', (e) => console.error('ERROR:', e.message));
transport.on('meters', (m) => {
  meterCount++;
  if (meterCount <= 3) {
    console.log(
      `METER #${meterCount}: micIn=${m.micIn.db.toFixed(1)}dB micOut=${m.micOut.db.toFixed(1)}dB streamOut=${m.streamMix[6].db.toFixed(1)}/${m.streamMix[7].db.toFixed(1)}dB`
    );
  }
});
transport.on('stateDump', (fields) => {
  stateCount++;
  console.log(`STATE DUMP #${stateCount}: ${fields.length} direct fields decoded`);
});

if (transport.connect()) {
  console.log('Connected! Listening for 1.5s...');
  setTimeout(() => {
    console.log(`Summary: meters=${meterCount}, stateDumps=${stateCount}`);
    transport.disconnect();
    process.exit(0);
  }, 1500);
} else {
  process.exit(1);
}
