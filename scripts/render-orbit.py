"""Render the README animation from four verified Godot captures. Requires Pillow."""
from pathlib import Path
from PIL import Image, ImageDraw, ImageFont
from functools import lru_cache
import sys

folder = Path(sys.argv[1])
dest = Path('docs/assets')
base = Path('/System/Library/Fonts')
faces = [base/'Supplemental/Arial Bold.ttf', base/'Menlo.ttc']

@lru_cache
def font(size, mono=False):
    face = faces[int(mono)]
    return ImageFont.truetype(str(face) if face.exists() else ('DejaVuSansMono.ttf' if mono else 'DejaVuSans-Bold.ttf'), size)

mint, red, white, blue = '#72fcdc','#ff927c','#f4f6ff','#9eb9ff'
parts = [
    ('before','Find the typo','run_playtest','Expected  "Launch"','Received  "Lauch"',red),
    ('before','Review the diff','scene.set_property','-  Lauch','+  Launch',mint),
    ('after','Apply & save','scene.save','Launch.text updated','Scene written to disk',blue),
    ('playing','Test the click','run_playtest','Button pressed','IN ORBIT     PASS',mint),
    ('restored','Roll it back','rollback_scene_change','Original file restored','Byte match   PASS',mint),
]
images = {k:Image.open(folder/(k+'.png')).convert('RGB').resize((640,360),Image.Resampling.LANCZOS) for k,*_ in parts}
mask=Image.new('L',(640,360))
ImageDraw.Draw(mask).rounded_rectangle((0,0,639,359),15,fill=255)

def frame(index,t):
    key,headline,tool,first,second,accent=parts[index]
    img=Image.new('RGB',(1120,530),'#090e1c')
    draw=ImageDraw.Draw(img)
    def label(x,y,txt,px,col=white,mono=False):
        draw.text((x,y),txt,font=font(px,mono),fill=col,anchor='lm')
    for x in range(24,1110,24):
        for y in range(96,445,24):
            draw.point((x,y),'#263759')
    draw.ellipse((36,26,66,56),outline=mint,width=3)
    draw.arc((30,32,72,50),348,192,fill=mint,width=3)
    draw.ellipse((59,24,67,32),fill=mint)
    label(84,42,'Godot Safe Change MCP',26)
    label(795,42,'ORBIT COURIER   /   GODOT 4',17,blue,True)
    draw.line((36,78,1084,78),'#283451')
    draw.rounded_rectangle((442,101,1086,465),17,fill='#354a72')
    img.paste(images[key],(444,103),mask)
    label(36,145,f'0{index+1}  /  05',19,accent,True)
    label(34,205,headline,42)
    label(37,260,tool,21,blue,True)
    draw.rounded_rectangle((36,310,410,424),11,fill='#121e35',outline='#2b3a59')
    label(54,345,first,20,red if index==1 else white,True)
    label(54,389,second,20,accent,True)
    if index!=3:
        draw.rounded_rectangle((474,343,698,405),13,outline=accent,width=3)
    if index==2:
        p=min(1,t*1.65)**2
        x,y=round(835-205*p),round(428-48*p)
        if t>.64:
            r=int((t-.64)*95)
            draw.ellipse((x-r,y-r,x+r,y+r),outline=white,width=2)
        draw.polygon([(x,y),(x+4,y+26),(x+10,y+19),(x+16,y+29),(x+22,y+25),(x+15,y+15),(x+25,y+14)],fill=white,outline='#15213b',width=2)
    for i in range(5):
        x=36+i*212
        draw.rounded_rectangle((x,495,x+200,500),2,fill='#2d3955')
        w=200 if i<index else int(t*200) if i==index else 0
        if w: draw.rounded_rectangle((x,495,x+w,500),2,fill=mint)
    return img

frames=[frame(i,j/23) for i in range(5) for j in range(24)]
# One palette keeps the still regions stable across frame updates.
palette=Image.new('RGB',(1120,530*5))
for i in range(5): palette.paste(frames[i*24],(0,i*530))
palette=palette.quantize(256)
frames=[im.quantize(palette=palette,dither=Image.Dither.NONE) for im in frames]
frames[0].save(dest/'orbit-courier.gif',save_all=True,append_images=frames[1:],duration=100,loop=0,optimize=False,disposal=1)
