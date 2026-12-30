from pathlib import Path
import json,re,concurrent.futures
import numpy as np
from PIL import Image
import pytesseract
pytesseract.pytesseract.tesseract_cmd='C:/Program Files/Tesseract-OCR/tesseract.exe'
expected=[[10,10,10,10,10,150],[50,25],[5,10,10,10,10,50,5],[40,5,5,5],[10,20,10,20,15,50],[20,10,10,5,5,10],[10,10,10,15,10,100,5],[50,10,5,5,10],[30,10,10,15,10,100],[40,10,5,10],[10,20,10,10,10,100,5],[50,10,10,10,5,5,10],[20,10,10,10,100],[20,10,5,10],[10,10,10,10,10,100,5],[60,10,5,5,5,5,10,20],[10,40,10,20,10,50],[30,5,20],[10,10,10,10,100,1],[40,5,5,20],[10,10,10,15,10,50],[50,10,5,5,20],[10,15,10,150,5],[30,10,10,5,20],[20,30,10,20,15,10,50,1],[60,10,10,10],[10,10,15,10,50,5],[50,10,5,10,20],[10,10,10,10,5,10,10,50],[50,10,10,10,5,20],[20,10,20,10,15],[20,30],[20,10,20,10,15,10,150,5],[40,10,5,20],[20,10,15,10,15,5,50],[40,10,5,20],[10,10,10,50,1],[40,10,5,5,10,10,20],[20,10,15,10,10,15,10,150,5],[50,10,10,5],[10,10,20,10,10,10,100],[30,10,5,5],[10,10,20,10,10,10,5],[60,10,5],[10,10,20,10,10,150,1],[40,10,5,5,5,5],[10,10,10,100,5,1],[40,5,5,10,10],[10,20,15,10,15,50],[50,10,5],[10,10,10,10,100,1],[50,10,10,5,5],[20,20,20,10,20,10,100,1],[40,10,5],[10,10,10,10,5,100],[60,5,10],[20,40,15,40,20,10,250,5,1],[200,50,10,10,20,30,20,25,10,10]]
folder=Path('tmp/monthly-packing-export')
files=sorted(folder.glob('*.png'),key=lambda p:int(re.search(r'หน้า(\d+)\.png$',p.name).group(1)))
assert len(files)==58

def read_page(pair):
 i,path=pair
 im=Image.open(path).convert('RGB'); pixels=np.array(im)
 yellow=(pixels[:,:,0]>200)&(pixels[:,:,1]>150)&(pixels[:,:,2]<70)
 yy=np.where(yellow.sum(axis=1)>im.width*.6)[0]
 assert len(yy)>10,(i,'no total row')
 dark=(pixels.max(axis=2)<100)
 ys=np.where(dark.sum(axis=1)>im.width*.8)[0]
 groups=[]
 for y in ys:
  if not groups or y>groups[-1][-1]+1:groups.append([y])
  else:groups[-1].append(y)
 lines=[g[0] for g in groups if g[0]<yy[0]]
 top,bottom=lines[-2:]
 vertical=np.where(dark[top+3:bottom-3,:].sum(axis=0)>(bottom-top-6)*.9)[0]
 borders=[]
 for x in vertical:
  if not borders or x>borders[-1][-1]+1:borders.append([x])
  else:borders[-1].append(x)
 xs=[int(np.mean(g)) for g in borders]
 assert len(xs)==len(expected[i])+2,(i,xs)
 def numbers(y0,y1):
  result=[]
  for a,b in zip(xs[1:-1],xs[2:]):
   cell=im.crop((a+5,y0,b-5,y1)).convert('L').point(lambda value: 0 if value<100 else 255)
   cell=cell.resize((cell.width*2,cell.height*2))
   text=pytesseract.image_to_string(cell,config='--psm 7 -c tessedit_char_whitelist=0123456789')
   digits=re.sub(r'[^0-9]','',text)
   result.append(int(digits) if digits else None)
  return result
 data=numbers(top+4,bottom-3)
 total=numbers(int(yy[0])+3,int(yy[-1])-2)
 name=(np.array(im.crop((40,top+4,300,bottom-3)).convert('L'))<100)
 coords=np.argwhere(name)
 name=name[coords[:,0].min():coords[:,0].max()+1,coords[:,1].min():coords[:,1].max()+1]
 return {'page':i+1,'data':data,'total':total,'name':name,'match':data==expected[i] and total==expected[i]}

with concurrent.futures.ThreadPoolExecutor(max_workers=8) as pool:rows=list(pool.map(read_page,enumerate(files)))
refs=[rows[0]['name'],rows[1]['name']]
name_errors=[]
for i,row in enumerate(rows):
 reference=refs[i%2]; name=row.pop('name')
 if name.shape!=reference.shape or np.mean(name!=reference)>.02:name_errors.append(i+1)
report={'pages':len(rows),'numeric_cells_checked':sum(len(r['data'])+len(r['total']) for r in rows),'quantity_differences':[r for r in rows if not r['match']],'shop_name_bitmap_differences':name_errors}
Path('tmp/monthly-packing-export-verification.json').write_text(json.dumps(report,ensure_ascii=False,indent=2),encoding='utf-8')
print(json.dumps(report,ensure_ascii=False,indent=2))
