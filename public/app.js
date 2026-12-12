const socket=io();
const $=id=>document.getElementById(id);
let mode="register",me=null,peer=null,pc=null,localStream=null,screenStream=null,screenSender=null,incoming=null,muted=false,pendingCandidates=[];
const rtcConfig={iceServers:[{urls:"stun:stun.l.google.com:19302"}]};
socket.on("connect",()=>{$("net").textContent="Online";});
socket.on("disconnect",()=>{$("net").textContent="Reconnecting…";});
function setState(t){$("callState").textContent=t;}
function showMessage(t){$("authMsg").textContent=t||"";}
function controls(active){$("hangup").disabled=!active;$("mute").disabled=!active;$("shareScreen").disabled=!active||!navigator.mediaDevices?.getDisplayMedia;}
function attachPeerHandlers(){
 pc.ontrack=e=>{
  const stream=e.streams?.[0]||new MediaStream([e.track]);
  if(e.track.kind==="video"){$("remoteVideo").srcObject=stream;$("screenSharePanel").classList.remove("hidden");$("remoteVideo").play().catch(()=>{});}
  else $("remoteAudio").srcObject=stream;
 };
 pc.onicecandidate=e=>{if(e.candidate&&peer)socket.emit("signal",{to:peer,data:{candidate:e.candidate}});};
 pc.onconnectionstatechange=()=>{if(!pc)return;if(pc.connectionState==="connected"){setState("Connected · you're in the room");controls(true);}else if(["failed","disconnected"].includes(pc.connectionState)){setState("Connection interrupted. Check both networks and try again.");}};
}
async function getMic(){return navigator.mediaDevices.getUserMedia({audio:true,video:false});}
async function flushCandidates(){if(!pc?.remoteDescription)return;for(const c of pendingCandidates.splice(0)){try{await pc.addIceCandidate(c);}catch(e){console.warn(e);}}}
function cleanup(){
 pendingCandidates=[];if(pc){pc.close();pc=null;}
 if(localStream){localStream.getTracks().forEach(t=>t.stop());localStream=null;}
 if(screenStream){screenStream.getTracks().forEach(t=>t.stop());screenStream=null;}
 screenSender=null;$("remoteAudio").srcObject=null;$("remoteVideo").srcObject=null;$("screenSharePanel").classList.add("hidden");
 $("shareScreen").textContent="Share screen";peer=null;incoming=null;controls(false);
}
document.querySelectorAll(".tab").forEach(b=>b.onclick=()=>{
 mode=b.dataset.mode;document.querySelectorAll(".tab").forEach(x=>x.classList.toggle("active",x===b));
 $("nameLabel").classList.toggle("hidden",mode==="login");$("name").classList.toggle("hidden",mode==="login");
 $("numberLabel").classList.toggle("hidden",mode!=="login");$("number").classList.toggle("hidden",mode!=="login");
 $("authSubmit").textContent=mode==="login"?"Log in":"Create my number";showMessage("");
});
$("authForm").onsubmit=e=>{
 e.preventDefault();showMessage("Please wait…");
 socket.emit(mode==="register"?"register":"login",mode==="register"?{name:$("name").value,password:$("password").value}:{number:$("number").value,password:$("password").value},r=>{
  if(!r.ok)return showMessage(r.error);
  me=r.user;$("auth").classList.add("hidden");$("app").classList.remove("hidden");
  $("welcome").textContent="Welcome, "+me.name;$("myNumber").textContent=me.number;checkPstn();
 });
};
async function checkPstn(){
 const r=await fetch("/api/config").then(x=>x.json()).catch(()=>({pstnReady:false}));
 $("pstn").disabled=!r.pstnReady;$("pstnInfo").textContent=r.pstnReady?"Provider configured. International calling may incur charges.":"Ordinary phone calls need a separately configured paid telecom provider.";
}
$("copy").onclick=()=>navigator.clipboard?.writeText(me.number);
$("call").onclick=()=>startCall($("dial").value.trim());
async function startCall(to){
 if(!/^\d{8}$/.test(to))return setState("Enter a valid 8-digit WorldCall ID.");
 if(peer)return setState("End your current call before starting another.");
 peer=to;setState("Calling "+to+"…");
 socket.emit("call-user",{to},async r=>{
  if(!r.ok){setState(r.error);peer=null;return;}
  try{localStream=await getMic();pc=new RTCPeerConnection(rtcConfig);localStream.getTracks().forEach(t=>pc.addTrack(t,localStream));attachPeerHandlers();const offer=await pc.createOffer();await pc.setLocalDescription(offer);socket.emit("signal",{to:peer,data:{description:pc.localDescription}});setState("Calling · waiting for them to answer…");}
  catch(e){setState("Call setup failed: "+e.message);cleanup();}
 });
}
socket.on("incoming-call",async({from})=>{
 if(peer||incoming){socket.emit("hangup",{to:from.number});return;}
 incoming=from;
 if(!confirm("Incoming WorldCall from "+from.name+" ("+from.number+"). Accept?")){socket.emit("hangup",{to:from.number});incoming=null;setState("Call declined.");return;}
 peer=from.number;
 try{localStream=await getMic();pc=new RTCPeerConnection(rtcConfig);localStream.getTracks().forEach(t=>pc.addTrack(t,localStream));attachPeerHandlers();setState("Joining call…");}
 catch(e){setState("Microphone permission is needed: "+e.message);cleanup();}
 incoming=null;
});
socket.on("signal",async({from,data})=>{
 if(!peer)peer=from;if(peer!==from)return;
 try{
  if(data.description){
   if(!pc){localStream=await getMic();pc=new RTCPeerConnection(rtcConfig);localStream.getTracks().forEach(t=>pc.addTrack(t,localStream));attachPeerHandlers();}
   await pc.setRemoteDescription(data.description);await flushCandidates();
   if(data.description.type==="offer"){const answer=await pc.createAnswer();await pc.setLocalDescription(answer);socket.emit("signal",{to:peer,data:{description:pc.localDescription}});}
   if(pc.connectionState==="connected")controls(true);
  }else if(data.candidate){if(pc?.remoteDescription){try{await pc.addIceCandidate(data.candidate);}catch(e){console.warn(e);}}else pendingCandidates.push(data.candidate);}
 }catch(e){setState("Connection error: "+e.message);}
});
socket.on("peer-hangup",()=>{setState("The other person ended the call.");cleanup();});
socket.on("session-ended",()=>{alert("This account was signed in on another device.");location.reload();});
$("hangup").onclick=()=>{if(peer)socket.emit("hangup",{to:peer});cleanup();setState("Call ended.");};
$("shareScreen").onclick=async()=>{
 if(!pc||!peer)return setState("Start a call first.");
 if(pc.connectionState!=="connected"||pc.signalingState!=="stable")return setState("Wait until the call is fully connected.");
 if(screenStream){await stopScreenShare();return;}
 try{
  screenStream=await navigator.mediaDevices.getDisplayMedia({video:true,audio:false});
  const track=screenStream.getVideoTracks()[0];screenSender=pc.addTrack(track,screenStream);
  track.onended=()=>{if(screenStream)stopScreenShare();};
  const offer=await pc.createOffer();await pc.setLocalDescription(offer);socket.emit("signal",{to:peer,data:{description:pc.localDescription}});
  $("shareScreen").textContent="Stop sharing";setState("You're sharing your screen. Stop anytime.");
 }catch(e){setState(e.name==="NotAllowedError"?"Screen sharing was cancelled.":"Screen share error: "+e.message);if(screenStream)screenStream.getTracks().forEach(t=>t.stop());screenStream=null;screenSender=null;}
};
async function stopScreenShare(){
 if(!screenStream)return;if(screenSender&&pc){try{pc.removeTrack(screenSender);}catch(e){}screenSender=null;}
 screenStream.getTracks().forEach(t=>t.stop());screenStream=null;$("shareScreen").textContent="Share screen";
 if(pc&&peer&&pc.signalingState==="stable"){try{const offer=await pc.createOffer();await pc.setLocalDescription(offer);socket.emit("signal",{to:peer,data:{description:pc.localDescription}});}catch(e){setState("Screen stopped; reconnect if video remains.");}}
 setState("Screen sharing stopped.");
}
$("mute").onclick=()=>{muted=!muted;localStream?.getAudioTracks().forEach(t=>t.enabled=!muted);$("mute").textContent=muted?"Unmute":"Mute";};
$("pstn").onclick=()=>setState("Ordinary phone calling is not configured on this prototype.");
$("logout").onclick=()=>location.reload();
