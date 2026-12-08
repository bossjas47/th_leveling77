# โมเดลและภาพฉาก

สไตล์รวม: **อนิเมะเซลเชด สีเข้ม** แสงสกิลม่วง/น้ำเงิน ใส่ท่อนสไตล์ด้านล่างต่อท้ายทุก prompt เพื่อให้ทุกชิ้นเข้าชุดกัน

```
anime cel-shaded, dark moody palette, deep purple and navy shadows, clean flat shading,
bold outlines, stylized low-poly game asset, single character, full body, A-pose,
neutral grey background, no weapon in hand, no base, no text
```

งบประมาณ: ชิ้นละ ~฿9.63 เผื่อปั้นซ้ำ 2 รอบต่อชิ้น ชุดด้านล่าง 3 ตัว ≈ ฿60

## โมเดลตัวละคร (ปั้น 3D)

| ไฟล์ที่ต้องวาง | prompt (ต่อด้วยท่อนสไตล์) |
|---|---|
| `client/public/models/player.glb` | `young Thai hunter, short black hair, dark tactical jacket with subtle Thai kranok pattern trim, cargo pants, combat boots, fingerless gloves, calm determined face` |
| `client/public/models/goblin.glb` | `small goblin, hunched posture, olive green skin, long pointed ears, yellow eyes, ragged loincloth, crude bone necklace, sharp teeth, wiry arms` |
| `client/public/models/goblin_boss.glb` | `hulking goblin chieftain, dark green scarred skin, one broken tusk, rusted iron shoulder plates, tattered red war banner on back, skull trophies on belt, massive arms, menacing` |

ตั้งค่าตอนปั้น: `orientation` = หันหน้าตรง (front), ที่เหลือปล่อยให้โมเดลเลือก

หลังปั้น ก่อนวางไฟล์:

1. **ย่อไฟล์** ไฟล์ดิบจาก Tripo หนักราว 30 MB และมีสามเหลี่ยมนับล้าน ห้ามวางลงเกมตรง ๆ ให้รัน:

   ```bash
   npm run optimize -- <ไฟล์ดิบ.glb> <ชื่อ> --tris <จำนวนสามเหลี่ยม>
   ```

   คำสั่งนี้ลดโพลิกอน ย่อ texture เป็น WebP 512px บีบอัด แล้วบันทึกที่ `client/public/models/<ชื่อ>.glb`
   เป้าที่แนะนำ: ตัวเอกและบอส `--tris 10000`, มอนทั่วไป `--tris 4000`, อาวุธ `--tris 3000`
   (ดาบไม้: 1,062,508 สามเหลี่ยม 30.84 MB → 3,000 สามเหลี่ยม 0.06 MB)
2. ตัวละครที่จะใส่กระดูก ให้ใส่กระดูกก่อนแล้วค่อยย่อไฟล์เป็นขั้นสุดท้าย
3. **ใส่กระดูกและท่า** (ไม่ใส่ก็ได้ ตัวจะเลื่อนไปทั้งท่ายืน): อัปโหลดเข้า Mixamo → Auto-Rig → ดาวน์โหลดท่า Idle และ Walking → รวมใน Blender ตั้งชื่อคลิปให้มีคำว่า `idle` และ `walk` (เกมหาคลิปจากชื่อ)
4. Export เป็น **glTF Binary (.glb)** ให้ตัวหันไปทาง +Z ไม่ต้องสนขนาด เกมปรับความสูงให้เอง (ผู้เล่น 1.8, goblin 1.2, บอส 2.6 หน่วย)

วางไฟล์แล้วรีเฟรชหน้าเว็บ ไฟล์ไหนยังไม่มี เกมใช้รูปทรงแทนต่อไป

## ภาพฉาก (Image Gen ไม่ใช่ 3D)

ฉากเป็นภาพนิ่งวางบนพื้น ตัวละคร 3D เดินอยู่บนภาพ การเดินชนใช้ตารางใน `shared/src/index.ts` ไม่ได้ดูจากภาพ

มุมกล้องต้องตรงกับเกม: **ไอโซเมตริก 2:1** (มองเฉียงลง 30° หมุน 45°) ช่องพื้น 1 ช่องในภาพเป็นข้าวหลามตัดกว้าง 2 ส่วน สูง 1 ส่วน

```
isometric 2:1 game map, top-down 30 degree camera, 45 degree rotation, orthographic, no perspective,
<เนื้อหาฉาก>, anime cel-shaded background art, dark moody palette, deep purple and navy,
neon accent lights, no characters, no text, no UI
```

| ฉาก | เนื้อหาฉาก |
|---|---|
| กรุงเทพฯ | `modern Bangkok street plaza at night, shophouses, 7-eleven style convenience store, street food carts, tangled power lines, BTS skytrain pillar, tuk-tuk parked, a glowing purple dimensional gate portal in the center of the plaza` |
| Gate แรงก์ E | `underground goblin cave dungeon, rough stone walls, wooden palisades, campfires, bone piles, crude tents, glowing purple crystals, a large chieftain throne area in one corner` |

วิธีที่ได้ผลแน่นอนที่สุด: เปิดเกม กด **G** ให้เห็นช่องชนสีแดง ถ่ายภาพหน้าจอ แล้วให้ Image Gen วาดทับตามผังนั้น (image-to-image) ภาพจะตรงกับกำแพงโดยไม่ต้องขยับเอง

### ใส่ภาพเข้าเกม

วางไฟล์ที่ `client/public/maps/` แล้วเพิ่มใน `client/src/art.ts`:

```ts
export const MAP_ART = {
  bangkok: { background: '/maps/bangkok.webp', pixelsPerUnit: 64, originX: 1448, originY: 40 },
};
```

- `pixelsPerUnit` = ความกว้างของข้าวหลามตัด 1 ช่องพื้นในภาพ (พิกเซล) ÷ 1.4142
- `originX`, `originY` = พิกเซลในภาพที่เป็นมุมบนสุดของแผนที่ (ช่อง 0,0)

กด **G** ในเกมเพื่อดูช่องชนซ้อนบนภาพ ปรับสามค่านี้จนกำแพงสีแดงทับฐานกำแพงในภาพพอดี

### ของที่ตัวละครเดินหลังได้ (เสา ต้นไม้ หลังคา)

ตัดวัตถุนั้นเป็น PNG พื้นใส แล้วเพิ่ม `occluders: [{ image: '/maps/pillar.png', x: 12.5, z: 8.5 }]` โดย `x,z` คือช่องที่ฐานวัตถุแตะพื้น (กลางขอบล่างของภาพ) ส่วนนี้เขียนไว้แล้วแต่ยังไม่ได้ทดสอบกับภาพจริง

## อาวุธ

ปั้นเป็นชิ้นเดียว ใบชี้ขึ้น ด้ามอยู่ล่าง (ดู prompt ดาบไม้ด้านล่าง) ไม่ต้องใส่กระดูก เกมวางอาวุธไว้ในมือขวาให้เอง: ถ้าตัวละครมีกระดูกชื่อลงท้าย `RightHand` (แบบ Mixamo) จะติดกับกระดูกนั้น ถ้าไม่มีจะวางข้างลำตัว ตอนนี้ผู้เล่นทุกคนถือ `wooden_sword.glb`

```
short wooden training sword, single object, straight blade pointing up, simple cord-wrapped grip,
worn oak wood with small chips, anime cel-shaded, dark moody palette, clean flat shading,
bold outlines, stylized low-poly game asset, neutral grey background
```

ช่อง negative_prompt (แยกช่อง อย่าพิมพ์ต่อท้าย prompt): `hand, character, base, pedestal, stand, scabbard, text`

## ภาพผังนำ (layout guide)

`docs/guides/gate_e.png` และ `docs/guides/bangkok.png` คือผังของแต่ละแผนที่จากมุมกล้องของเกม ใช้เป็นภาพอ้างอิงตอนเจนภาพฉาก (image-to-image) เพื่อให้กำแพงในภาพตรงกับกำแพงในเกม

ภาพที่เจนโดยคงกรอบภาพเดิมของผัง ใช้ค่าวางตำแหน่งนี้ใน `MAP_ART` (ทั้งสองแผนที่เท่ากัน) แล้วคูณทั้งสามค่าด้วย `ความกว้างภาพที่ได้ ÷ 1813`:

```ts
{ pixelsPerUnit: 48, originX: 702.8, originY: 82.2 }
```

สร้างผังใหม่หลังแก้แผนที่: เปิด `npm run dev:client` แล้วรัน `node tools/guide.cjs <mapId> docs/guides/<mapId>.png`

## เอฟเฟกต์ (pixelfx)

เอฟเฟกต์สกิลเป็นแผ่นสไปรต์พิกเซลอาร์ตที่สร้างด้วยโค้ดจาก [pixelfx](https://github.com/patch-gg/pixelfx) (MIT) ไม่มีค่าปั้น ไฟล์อยู่ที่ `client/public/fx/` และลงทะเบียนใน `SHEETS` ของ `client/src/scene.ts`

`shadow_burst.webp` สร้างจาก `explosions/plasma-explosion` ย้อมสีม่วง:

```bash
node tools/render.mjs explosions/plasma-explosion --sheet --opts '{"palette":["#0a0418","#22104a","#4a1f9a","#7a3df0","#b07cff","#e2ccff","#ffffff"],"accent":["#1a0830","#5a1fb0","#a04dff","#d9a8ff","#ffffff"]}'
```

แล้วแปลง PNG เป็น WebP แบบ lossless
