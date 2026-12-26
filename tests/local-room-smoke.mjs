import assert from 'node:assert/strict';
const base='http://localhost:'+ (process.env.TEST_PORT || '8799');
const post=(path,body)=>fetch(base+path,{method:'POST',headers:{'content-type':'application/json'},body:JSON.stringify(body)});
const create=await post('/api/rooms',{});assert.equal(create.status,200);const {code,ticket}=await create.json();
assert.match(code,/^[1-9]\d{3}$/);
assert.ok(typeof ticket==='string' && ticket.includes('.'));
assert.equal((await post('/api/rooms/join',{code})).status,200);
const peers=[];
async function join() {
  const ws=new WebSocket(base.replace('http:', 'ws:')+'/api/rooms/'+code+'/ws?name=Guest&ticket='+encodeURIComponent(ticket));
  const packets=[];
  ws.addEventListener('message',e=>packets.push(JSON.parse(e.data)));
  const p={ws,packets,send:data=>ws.send(JSON.stringify(data))};peers.push(p);
  await wait(()=>packets.some(p=>p.type==='welcome'));return p;
}
async function wait(fn){for(let i=0;i<180;i++){if(fn())return;await new Promise(r=>setTimeout(r,25));}throw Error('Timed out waiting for room packet');}
try {
  const white=await join(),black=await join(),spectator=await join();
  white.send({type:'chess',action:'take-seat',seat:'w'});black.send({type:'chess',action:'take-seat',seat:'b'});
  await wait(()=>spectator.packets.some(p=>p.state?.status==='active'));
  for(const [i,uci] of ['e2e4','e7e5','g1f3','b8c6','f1b5','a7a6'].entries()){
    (i%2 ? black : white).send({type:'chess',action:'move',uci});
    await wait(()=>spectator.packets.some(p=>p.state?.moveCount===i+1 && p.state.lastMove.to===uci.slice(2)));
  }
  white.send({type:'blueprint:stroke',id:'abc',pen:'chalk',points:[1,2,3,4]});
  white.send({type:'blueprint:shape',id:'sh1',kind:'arrow',pen:'mint',x1:100,y1:100,x2:500,y2:300});
  white.send({type:'sprint:start',minutes:50});
  await wait(()=>black.packets.some(p=>p.type==='sprint:state'));
  white.send({type:'activity:impostor',action:'start',category:'Places'});
  // Every connected guest participates, including the chess spectator.
  const view = peer => peer.packets.find(p => p.type === 'activity:impostor-state')?.state;
  await wait(() => peers.every(view));
  const views = peers.map(view);
  const crew = views.filter(v => v.yourRole === 'crew');
  const impostors = views.filter(v => v.yourRole === 'impostor');
  assert.equal(crew.length, 2);
  assert.equal(impostors.length, 1);
  assert.ok(crew[0].secretWord);
  assert.equal(crew[1].secretWord, crew[0].secretWord);
  assert.equal(impostors[0].secretWord, null);
  for (const v of views) {
    assert.equal(v.impostorPeerId, null);
    assert.deepEqual(v.impostorPeerIds, []);
  }
  white.send({type:'room-chat',id:'smoke-chat-1',text:'Hallo from White!'});
  await wait(()=>black.packets.some(p=>p.type==='room-chat' && p.message?.text==='Hallo from White!'));
  await wait(()=>white.packets.some(p=>p.type==='room-chat-ack' && p.id==='smoke-chat-1'));
  white.send({type:'watch',active:true,kind:'youtube',videoId:'dQw4w9WgXcQ',playing:true,positionSec:42});
  await wait(()=>black.packets.some(p=>p.type==='watch' && p.watch?.videoId==='dQw4w9WgXcQ'));
  while(peers.length<10) await join();
  const welcome=peers.at(-1).packets.find(p=>p.type==='welcome');
  assert.equal(welcome.chessState.moveCount,6);assert.equal(welcome.stage.sprint.minutes,50);assert.equal(welcome.stage.segments.length,1);assert.equal(welcome.stage.shapes.length,1);
  assert.equal(welcome.chatHistory.length,1);assert.equal(welcome.chatHistory[0].text,'Hallo from White!');
  assert.equal(welcome.watchState.videoId,'dQw4w9WgXcQ');assert.equal(welcome.watchState.positionSec,42);
  const full=await post('/api/rooms/join',{code});assert.equal(full.status,409);
  assert.doesNotMatch(await full.text(),/\b10\b/);
  console.log('Guest allocation and join, six spectator moves, room chat/watch replay, ten simultaneous sockets and silent eleventh-peer rejection passed.');
} finally {for(const p of peers) p.ws.close();}

