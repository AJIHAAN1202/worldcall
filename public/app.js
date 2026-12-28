const socket=io();
const $=id=>document.getElementById(id);
let maintenanceActive=false;
function applyMaintenanceScreen(enabled){
 maintenanceActive=enabled===true;
 const screen=$("wcMaintenanceScreen");
 if(!screen)return;
 const developer=me?.isDeveloper===true&&me?.role==="developer";
 const customerBlocked=maintenanceActive&&!developer;
 screen.classList.toggle("hidden",!customerBlocked);
 if(customerBlocked){
  $("app")?.classList.add("hidden");
  $("auth")?.classList.add("hidden");
 }else if(me){
  $("auth")?.classList.add("hidden");
  $("app")?.classList.remove("hidden");
 }else{
  $("app")?.classList.add("hidden");
  $("auth")?.classList.remove("hidden");
 }
}
function refreshMaintenanceStatus(){
 fetch("/api/maintenance",{cache:"no-store"}).then(r=>r.ok?r.json():null).then(data=>{if(data)applyMaintenanceScreen(data.enabled);}).catch(()=>{});
}
// Install the two meeting-room actions before the rest of the workspace initialises.
document.addEventListener("click",event=>{
 const button=event.target?.closest?.("#call, #shareInvite");
 if(!button)return;
 event.preventDefault();
 if(button.id==="call"){
  if(!button.disabled)startCall($("dial")?.value.trim()||"");
 }else{
  shareWorldCallInvite();
 }
},true);
let mode="register",me=null,authPassword=null,peer=null,peerName=null,selectedChatId=null,selectedChatType="direct",selectedGroupId=null,selectedGroupName="",selectedSpaceId=null,selectedChannelId=null,selectedChannelName="",currentSpaceRole="member",replyingToMessage=null,editingMessageId=null,typingStopTimer=null,remoteTypingTimer=null,lastTypingSentAt=0,pendingReadMessageIds=new Set(),pc=null,localStream=null,cameraStream=null,screenStream=null,screenSender=null,incoming=null,muted=false,videoEnabled=false,pendingCandidates=[];
let screenAudioContext=null,screenAudioDestination=null,screenAudioSources=[];
let accessPanelOpen=false;
let pendingAvatarData=null,profileSetupActive=false,profileEditorLoadedFor="",friendNicknames={};
let meetingLockedWorkspace=null,meetingLockedCategory=null;
let peerSetupPromise=null,peerSetupGeneration=0;
/* Incoming calls open on a visible meeting page before navigation is locked. */
function focusMeetingWorkspace(){
 const current=document.querySelector('.wc-world-tab[aria-selected="true"]')?.dataset.world;
 if(current==="gaming"){
  document.querySelector('.wc-game-navigation [data-category="voice"]')?.click();
  return;
 }
 if(current!=="personal")document.querySelector('.wc-world-tab[data-world="personal"]')?.click();
 document.querySelector('.wc-nav-menu [data-category="meetings"]')?.click();
}
/* Lock other workspaces and sidebar categories while a call is being set up or active. */
function updateMeetingWorkspaceLock(active){
 const tabs=document.querySelector(".wc-world-tabs");
 const buttons=[...document.querySelectorAll(".wc-world-tab[data-world]")];
 if(active){
  if(!meetingLockedWorkspace){
   const current=tabs?.querySelector('.wc-world-tab[aria-selected="true"]')?.dataset.world;
   meetingLockedWorkspace=current==="gaming"?"gaming":"personal";
   meetingLockedCategory=meetingLockedWorkspace==="gaming"?"voice":"meetings";
  }
 }else{meetingLockedWorkspace=null;meetingLockedCategory=null;}
 const locked=active===true&&!!meetingLockedWorkspace;
 buttons.forEach(button=>{
  const isLocked=locked&&button.dataset.world!==meetingLockedWorkspace;
  button.disabled=isLocked;
  button.setAttribute("aria-disabled",String(isLocked));
  button.classList.toggle("wc-workspace-locked",isLocked);
  if(isLocked)button.title="A meeting is active. End the meeting to switch workspaces.";
  else button.removeAttribute("title");
 });
 document.querySelectorAll(".wc-nav-menu [data-category],.wc-game-navigation [data-category]").forEach(button=>{
  const inPersonal=!!button.closest(".wc-nav-menu");
  const allowed=meetingLockedWorkspace==="personal"
   ? inPersonal&&button.dataset.category==="meetings"
   : !inPersonal&&button.dataset.category==="voice";
  const isLocked=locked&&!allowed;
  button.disabled=isLocked;
  button.setAttribute("aria-disabled",String(isLocked));
  button.classList.toggle("wc-workspace-locked",isLocked);
  if(isLocked)button.title="Your meeting is active here. End it before opening another section.";
  else button.removeAttribute("title");
 });
 if(tabs){
  tabs.dataset.meetingLocked=String(locked);
  tabs.setAttribute("aria-label",locked?"WorldCall meeting active. Other workspaces and sections are locked.":"WorldCall workspaces");
 }
}
let pageControlGranted=false,pageControlRequested=false,pageControlRequestSent=false,pageControlEnabled=false,controlPointerTimer=0,controlRequestTimer=0,lastControlPointerAt=0,remoteShareState=null;
let perfTimer=null,perfPrevious=new Map(),perfSeries={ping:[],bandwidth:[],fps:[]},uiFpsFrame=0,uiFpsCount=0,uiFpsLast=0,uiFpsValue=0;
let rtcConfig={iceServers:[{urls:"stun:stun.l.google.com:19302"},{urls:"stun:stun.cloudflare.com:3478"}],iceCandidatePoolSize:4};
let rtcConfigPromise=null;
function loadRtcConfig(){
 if(rtcConfigPromise)return rtcConfigPromise;
 rtcConfigPromise=new Promise(resolve=>{
  if(!socket.connected)return resolve(rtcConfig);
  socket.timeout(5000).emit("rtc-config",{},(error,result)=>{
   if(!error&&result?.ok&&Array.isArray(result.iceServers)&&result.iceServers.length)rtcConfig={iceServers:result.iceServers,iceCandidatePoolSize:4};
   resolve(rtcConfig);
  });
 });
 return rtcConfigPromise;
}
socket.on("connect",()=>{
 refreshMaintenanceStatus();
 $("net").textContent="Online";
 updateControlUI();
 const savedToken=localStorage.getItem("worldcall_remember_token");
 if(savedToken){
  socket.timeout(8000).emit("restore-session",{token:savedToken},(err,r)=>{
   if(err||!r?.ok){localStorage.removeItem("worldcall_remember_token");$("net").textContent="Sign in required";if(me){me=null;authPassword=null;$("app").classList.add("hidden");$("auth").classList.remove("hidden");}return;}
   finishAuthentication(r.user,null);$("net").textContent="Online";
  });
 }else if(me&&authPassword){
  socket.timeout(8000).emit("login",{number:me.number,password:authPassword},(err,r)=>{
   if(err||!r?.ok){$("net").textContent="Session expired";setState("Please log out and sign in again.");return;}
   me=r.user;$("net").textContent="Online";
  });
 }
});
socket.on("disconnect",()=>{$("net").textContent="Reconnecting…";updateControlUI();});
socket.on("maintenance-mode",payload=>applyMaintenanceScreen(payload?.enabled===true));
socket.on("connect_error",()=>{
 $("net").textContent="Server unavailable";
 if(!peer)setState("WorldCall server is not reachable. The meeting buttons are active, but calls need the server connection.");
});
function setState(t){$("callState").textContent=t;}
$("wcMaintenanceDeveloperLogin")?.addEventListener("click",()=>{
 $("wcMaintenanceScreen")?.classList.add("hidden");$("auth")?.classList.remove("hidden");$("app")?.classList.add("hidden");
 document.querySelector("[data-mode=login]")?.click();
});
function isCallConnected(){
 return !!pc&&(pc.connectionState==="connected"||pc.iceConnectionState==="connected"||pc.iceConnectionState==="completed");
}
let soundContext=null;
let incomingRingtoneTimer=0;
let incomingRingtoneStep=0;
function stopIncomingRingtone(){
 if(incomingRingtoneTimer){clearInterval(incomingRingtoneTimer);incomingRingtoneTimer=0;}
}
function playIncomingRingtone(){
 stopIncomingRingtone();
 try{
  const C=window.AudioContext||window.webkitAudioContext;if(!C)return;
  soundContext=soundContext||new C();
  const ringStep=()=>{
   if(!soundContext||soundContext.state==="closed")return;
   if(soundContext.state==="suspended")soundContext.resume().catch(()=>{});
   // Original, bright, repeating three-note electronic call pattern.
   const notes=[880,1174.66,1396.91,1174.66];
   const now=soundContext.currentTime;
   const oscillator=soundContext.createOscillator(),gain=soundContext.createGain();
   oscillator.type="sine";oscillator.frequency.value=notes[incomingRingtoneStep%notes.length];
   gain.gain.setValueAtTime(.0001,now);
   gain.gain.exponentialRampToValueAtTime(.075,now+.025);
   gain.gain.setValueAtTime(.075,now+.19);
   gain.gain.exponentialRampToValueAtTime(.0001,now+.27);
   oscillator.connect(gain);gain.connect(soundContext.destination);
   oscillator.start(now);oscillator.stop(now+.28);
   incomingRingtoneStep++;
  };
  incomingRingtoneStep=0;ringStep();
  incomingRingtoneTimer=setInterval(ringStep,390);
 }catch(error){console.warn("Incoming ringtone unavailable",error);}
}
function playUISound(kind){
 if(!$("soundToggle")?.checked)return;
 try{
  const C=window.AudioContext||window.webkitAudioContext;if(!C)return;
  soundContext=soundContext||new C();if(soundContext.state==="suspended")soundContext.resume();
  const oscillator=soundContext.createOscillator(),gain=soundContext.createGain();
  oscillator.type="sine";oscillator.frequency.value=kind==="connected"?660:520;
  gain.gain.setValueAtTime(.0001,soundContext.currentTime);
  gain.gain.exponentialRampToValueAtTime(.025,soundContext.currentTime+.015);
  gain.gain.exponentialRampToValueAtTime(.0001,soundContext.currentTime+.12);
  oscillator.connect(gain);gain.connect(soundContext.destination);oscillator.start();oscillator.stop(soundContext.currentTime+.13);
 }catch(e){}
}
function showMessage(t){$("authMsg").textContent=t||"";}
const isPhone=()=>/Android|iPhone|iPad|iPod|Mobile/i.test(navigator.userAgent);
function controls(active){$("hangup").disabled=!active;$("mute").disabled=!active;$("toggleVideo").disabled=!active;$("react").disabled=!active;$("toggleBoard").disabled=!active;$("raiseHand").disabled=!active;$("createPoll").disabled=!active;$("focusTimer").disabled=!active;$("shareScreen").disabled=!active||!screenSender;$("toggleCallAI").disabled=!active;$("toggleAccessPanel").classList.toggle("hidden",!active);$("shareScreen").textContent=screenStream?"Stop sharing":(isPhone()&&!navigator.mediaDevices?.getDisplayMedia?"Share camera":"Share screen");}
function createPeer(stream){
 pc=new RTCPeerConnection(rtcConfig);
 stream.getAudioTracks().forEach(t=>pc.addTrack(t,stream));
 const videoTransceiver=pc.addTransceiver("video",{direction:"sendrecv"});
 screenSender=videoTransceiver.sender;
 attachPeerHandlers();
}
function updateParticipantTiles(){
 const inCall=!!peer;
 $("stageWelcome").classList.toggle("hidden",inCall);
 $("meetingLiveLayout").classList.toggle("hidden",!inCall);
 $("localVideoTile").classList.toggle("hidden",!inCall);
 $("remoteVideoTile").classList.toggle("hidden",!inCall);
 $("localTileName").textContent=me?.name||"You";
 $("localTileCaption").textContent=(me?.name||"You")+(videoEnabled?" · Camera on":" · Camera off");
 $("localVideo").classList.toggle("hidden",!videoEnabled);
 $("localVideoPlaceholder").classList.toggle("hidden",videoEnabled);
 $("remoteTileName").textContent=peerName||"Participant";
 $("remoteTileCaption").textContent=(peerName||"Participant")+(remoteShareState?.kind==="camera"?" · Camera on":" · Camera off");
 const hasRemoteCamera=remoteShareState?.kind==="camera"&&!!$("remoteCameraVideo").srcObject;
 $("remoteCameraVideo").classList.toggle("hidden",!hasRemoteCamera);
 $("remoteVideoPlaceholder").classList.toggle("hidden",hasRemoteCamera);
 renderRemoteShareState();
}
function renderRemoteShareState(){
 const screenPanel=$("screenSharePanel"),screenVideo=$("remoteVideo"),cameraVideo=$("remoteCameraVideo");
 const isScreen=remoteShareState?.kind==="screen"&&!!screenVideo.srcObject;
 const isCamera=remoteShareState?.kind==="camera"&&!!cameraVideo.srcObject;
 screenPanel.classList.toggle("hidden",!isScreen);
 $("meetingLiveLayout").classList.toggle("presenting",isScreen);
 cameraVideo.classList.toggle("hidden",!isCamera);
 $("remoteVideoPlaceholder").classList.toggle("hidden",isCamera);
 $("remoteTileCaption").textContent=(peerName||"Participant")+(isCamera?" · Camera on":" · Camera off");
 if(isScreen){screenPanel.querySelector(".screen-share-title").textContent="SCREEN SHARED WITH YOU";screenVideo.play().catch(()=>{});}
 if(isCamera)cameraVideo.play().catch(()=>{});
}
function attachPeerHandlers(){
 pc.ontrack=e=>{
  const stream=e.streams?.[0]||new MediaStream([e.track]);
  if(e.track.kind==="video"){
   const video=$("remoteVideo"),cameraVideo=$("remoteCameraVideo");
   video.srcObject=stream;cameraVideo.srcObject=stream;
   e.track.onunmute=()=>{if(remoteShareState){video.play().catch(()=>{});cameraVideo.play().catch(()=>{});}renderRemoteShareState();};
   e.track.onended=()=>{video.srcObject=null;cameraVideo.srcObject=null;renderRemoteShareState();};
   renderRemoteShareState();
  }else $("remoteAudio").srcObject=stream;
 };
 pc.onicecandidate=e=>{if(e.candidate&&peer)socket.emit("signal",{to:peer,data:{candidate:e.candidate}});};
 pc.onconnectionstatechange=()=>{if(!pc)return;updateControlUI();if(isCallConnected()){setState("Connected · you're in the room");controls(true);refreshMediaDevices();startPerfMonitoring();playUISound("connected");}else if(["failed","disconnected","closed"].includes(pc.connectionState)){setState("Connection interrupted. Check both networks and try again.");controls(false);}};
 pc.oniceconnectionstatechange=()=>{
  updateControlUI();
  if(!pc)return;
  if(pc.iceConnectionState==="failed")setState("Meeting network path failed. A TURN relay may be needed on this network.");
  else if(pc.iceConnectionState==="disconnected")setState("Meeting connection interrupted. Trying to reconnect…");
  else if(["connected","completed"].includes(pc.iceConnectionState))setState("Connected · you're in the room");
 };
}
async function getMic(){
 const device=$("audioInput")?.value;
 const audioBase={echoCancellation:true,noiseSuppression:true,autoGainControl:true};
 if(device){
  try{return await navigator.mediaDevices.getUserMedia({audio:{...audioBase,deviceId:{exact:device}},video:false});}
  catch(error){
   if(!["NotFoundError","OverconstrainedError","ConstraintNotSatisfiedError"].includes(error.name))throw error;
   setState("Selected microphone unavailable. Trying your default microphone…");
  }
 }
 return navigator.mediaDevices.getUserMedia({audio:audioBase,video:false});
}
async function ensureLocalPeer(){
 if(pc)return pc;
 if(peerSetupPromise)return peerSetupPromise;
 const generation=peerSetupGeneration;
 const setup=(async()=>{
  const stream=localStream||await getMic();
  await loadRtcConfig();
  if(generation!==peerSetupGeneration){
   stream.getTracks().forEach(track=>track.stop());
   throw new Error("The meeting was cancelled.");
  }
  localStream=stream;
  if(!pc)createPeer(localStream);
  updateControlUI();
  return pc;
 })();
 peerSetupPromise=setup;
 try{return await setup;}
 finally{if(peerSetupPromise===setup)peerSetupPromise=null;}
}
async function refreshMediaDevices(){
 if(!navigator.mediaDevices?.enumerateDevices)return;
 try{
  const devices=await navigator.mediaDevices.enumerateDevices();
  for(const [id,kind,label] of [["cameraInput","videoinput","Camera"],["audioInput","audioinput","Microphone"],["audioOutput","audiooutput","Speaker"]]){
   const select=$(id),previous=select.value;select.replaceChildren();
   devices.filter(d=>d.kind===kind).forEach((d,i)=>{const option=document.createElement("option");option.value=d.deviceId;option.textContent=d.label||label+" "+(i+1);select.append(option);});
   if([...select.options].some(o=>o.value===previous))select.value=previous;
  }
 }catch(e){console.warn("Device list unavailable",e);}
}
$("refreshDevices").onclick=refreshMediaDevices;
$("cameraInput").addEventListener("change",switchCameraDevice);
$("audioInput").addEventListener("change",switchMicrophoneDevice);
$("audioOutput").addEventListener("change",applyAudioOutput);

async function flushCandidates(){if(!pc?.remoteDescription)return;for(const c of pendingCandidates.splice(0)){try{await pc.addIceCandidate(c);}catch(e){console.warn(e);}}}
function cleanup(){
  peerSetupGeneration++;peerSetupPromise=null;
  pendingIncomingSignals=[];incoming=null;hideIncomingCallPrompt();
  stopPerfMonitoring();
 if(peer&&sharedTimerInterval)socket.emit("meeting-timer-stop",{to:peer});
 stopSharedTimer(false);activePoll=null;handRaised=false;
 $("raiseHand").classList.remove("active");$("raiseHand").querySelector("small").textContent="Raise hand";
 $("handStatus").textContent="No raised hands";$("pollCard").classList.add("hidden");
 $("liveTools").classList.add("hidden");$("worldBoard").classList.add("hidden");$("toggleBoard").classList.remove("active");$("raiseHand").classList.remove("active");
 pendingCandidates=[];if(pc){pc.close();pc=null;}
 if(localStream){localStream.getTracks().forEach(t=>t.stop());localStream=null;}
 if(cameraStream){cameraStream.getTracks().forEach(t=>t.stop());cameraStream=null;}videoEnabled=false;$("toggleVideo").textContent="Turn on video";$("toggleVideo").classList.remove("active");$("localVideo").classList.add("hidden");$("localVideoPlaceholder").classList.remove("hidden");$("localVideo").srcObject=null;
 if(screenAudioContext){screenAudioSources.forEach(source=>{try{source.disconnect();}catch(e){}});screenAudioDestination?.stream.getTracks().forEach(track=>track.stop());screenAudioContext.close().catch(()=>{});screenAudioContext=null;screenAudioDestination=null;screenAudioSources=[];}
 if(screenStream){screenStream.getTracks().forEach(t=>t.stop());screenStream=null;}
 screenSender=null;remoteShareState=null;accessPanelOpen=false;peerName=null;if(controlRequestTimer)clearTimeout(controlRequestTimer);controlRequestTimer=0;pageControlGranted=false;pageControlRequested=false;pageControlRequestSent=false;pageControlEnabled=false;$("remotePointer").classList.add("hidden");$("remoteAudio").srcObject=null;$("remoteVideo").srcObject=null;$("remoteCameraVideo").srcObject=null;$("screenSharePanel").classList.add("hidden");$("localShareVideo").srcObject=null;$("localSharePreview").classList.add("hidden");
 $("shareScreen").textContent=isPhone()&&!navigator.mediaDevices?.getDisplayMedia?"Share camera":"Share screen";peer=null;incoming=null;updateMeetingWorkspaceLock(false);updateParticipantTiles();updateControlUI();controls(false);
}

// Personal / Organisation account choice and permanent Personal account flow.
let pendingSignupEmail="",pendingSignupPassword="";
function showAuthMessage(message){$("authMsg").textContent=message||"";}
function showAuthMode(nextMode){
 mode=nextMode;
 document.querySelectorAll(".tab").forEach(button=>button.classList.toggle("active",button.dataset.mode===nextMode));
 $("signupForm").classList.toggle("hidden",nextMode!=="register");
 $("loginForm").classList.toggle("hidden",nextMode!=="login");
 $("verifyStep").classList.add("hidden");
 showAuthMessage("");
}
function enterPersonal(){
 $("accountChoice").classList.add("hidden");
 $("organisationComing").classList.add("hidden");
 $("personalAuth").classList.remove("hidden");
 showAuthMode("register");
}
function returnToAccountChoices(){
 $("personalAuth").classList.add("hidden");
 $("organisationComing").classList.add("hidden");
 $("accountChoice").classList.remove("hidden");
 showAuthMessage("");
}
$("choosePersonal").onclick=enterPersonal;
$("chooseOrganisation").onclick=()=>{
 $("accountChoice").classList.add("hidden");
 $("personalAuth").classList.add("hidden");
 $("organisationComing").classList.remove("hidden");
};
$("backFromOrganisation").onclick=returnToAccountChoices;
$("backToAccountChoices").onclick=returnToAccountChoices;
document.querySelectorAll(".tab").forEach(button=>button.onclick=()=>showAuthMode(button.dataset.mode));

function applyProfileTheme(theme){
 const selected=["aurora","violet","cyber","emerald"].includes(theme)?theme:"aurora";
 document.body.dataset.appTheme=selected;
 if($("profileTheme"))$("profileTheme").value=selected;
}
function setAvatarElement(node,data,name){
 if(!node)return;
 node.style.backgroundImage=data?'url("'+data+'")':"";
 node.style.backgroundSize=data?"cover":"";
 node.style.backgroundPosition=data?"center":"";
 node.style.backgroundRepeat=data?"no-repeat":"";
 node.textContent=data?"":String(name||"W").trim().slice(0,1).toUpperCase();
 node.setAttribute("aria-label",data?"Profile photo":"Profile initial "+String(name||"W"));
}
function renderProfileAvatar(){
 setAvatarElement($("profileAvatarPreview"),pendingAvatarData,$("profileDisplayName")?.value||me?.name||"W");
 const sidebarAvatar=document.querySelector(".profile-row .avatar-me");
 setAvatarElement(sidebarAvatar,me?.avatarData||pendingAvatarData,$("welcome")?.textContent||me?.name||"W");
}
function showProfileSetup(){
 profileSetupActive=true;
 const card=$("profileSetup")?.querySelector(".profile-setup-card");
 const form=$("profileSettingsForm");
 if(card&&form&&form.parentElement!==card)card.append(form);
 $("auth").classList.add("hidden");
 $("app").classList.add("hidden");
 $("profileSetup").classList.remove("hidden");
 $("profileSetupAccount").textContent="YOUR WORLDCALL ID · "+me.number;
 $("profileDisplayName").value=me.name||"";
 $("profileUsername").value=(me.username||("player_"+me.number)).toLowerCase();
 $("profileTheme").value=me.theme||"aurora";
 pendingAvatarData=me.avatarData||null;
 $("profileSaveStatus").textContent="Your username is unique. Your WorldCall ID will stay the same.";
 $("saveProfile").textContent="Save profile & enter WorldCall ↗";
 applyProfileTheme(me.theme);
 renderProfileAvatar();
}
function fileToAvatarData(file){
 return new Promise((resolve,reject)=>{
  if(!file||!["image/jpeg","image/png","image/webp"].includes(file.type))return reject(new Error("Choose a JPG, PNG or WebP image."));
  if(file.size>8*1024*1024)return reject(new Error("Choose an image smaller than 8 MB."));
  const url=URL.createObjectURL(file),image=new Image();
  image.onload=()=>{
   try{
    const canvas=document.createElement("canvas"),size=256;
    canvas.width=size;canvas.height=size;
    const scale=Math.max(size/image.width,size/image.height);
    const width=image.width*scale,height=image.height*scale;
    const context=canvas.getContext("2d");
    context.drawImage(image,(size-width)/2,(size-height)/2,width,height);
    const data=canvas.toDataURL("image/jpeg",.82);
    URL.revokeObjectURL(url);
    if(data.length>380000)return reject(new Error("That photo is too detailed. Try a smaller image."));
    resolve(data);
   }catch(error){URL.revokeObjectURL(url);reject(error);}
  };
  image.onerror=()=>{URL.revokeObjectURL(url);reject(new Error("That image could not be opened."));};
  image.src=url;
 });
}
$("profileAvatarFile").addEventListener("change",async()=>{
 const file=$("profileAvatarFile").files?.[0];if(!file)return;
 $("profileSaveStatus").textContent="Preparing your profile photo…";
 try{pendingAvatarData=await fileToAvatarData(file);renderProfileAvatar();$("profileSaveStatus").textContent="Photo ready. Save your profile to keep it.";}
 catch(error){$("profileSaveStatus").textContent=error.message;$("profileAvatarFile").value="";}
});
$("clearProfileAvatar").onclick=()=>{pendingAvatarData=null;$("profileAvatarFile").value="";renderProfileAvatar();$("profileSaveStatus").textContent="Profile photo removed. Save your profile to confirm.";};
$("profileDisplayName").addEventListener("input",renderProfileAvatar);
$("profileUsername").addEventListener("input",()=>{$("profileUsername").value=$("profileUsername").value.toLowerCase().replace(/[^a-z0-9_]/g,"").slice(0,20);});
$("profileTheme").addEventListener("change",()=>applyProfileTheme($("profileTheme").value));
$("profileSettingsForm").onsubmit=event=>{
 event.preventDefault();
 const name=$("profileDisplayName").value.trim(),username=$("profileUsername").value.trim().toLowerCase(),theme=$("profileTheme").value;
 if(name.length<2)return $("profileSaveStatus").textContent="Display name must have at least 2 characters.";
 if(!/^[a-z0-9_]{3,20}$/.test(username))return $("profileSaveStatus").textContent="Username must be 3–20 characters using letters, numbers or underscores.";
 $("saveProfile").disabled=true;$("saveProfile").textContent="Saving your profile…";$("profileSaveStatus").textContent="Saving securely to your WorldCall account…";
 socket.timeout(15000).emit("save-profile",{name,username,avatarData:pendingAvatarData,theme},(error,result)=>{
  $("saveProfile").disabled=false;$("saveProfile").textContent=profileSetupActive?"Save profile & enter WorldCall ↗":"Save profile changes";
  if(error){$("profileSaveStatus").textContent="WorldCall did not respond. Try again.";return;}
  if(!result?.ok){$("profileSaveStatus").textContent=result?.error||"Your profile could not be saved.";return;}
  me=result.user;applyProfileTheme(me.theme);renderProfileAvatar();
  if(profileSetupActive){enterAuthenticatedWorkspace();setState("Your WorldCall profile is ready.");}
  else{$("profileSaveStatus").textContent="Profile saved successfully.";$("welcome").textContent=me.name;$("profileUsernameLabel").textContent="@"+me.username;renderProfileAvatar();}
 });
};
function enterAuthenticatedWorkspace(){
 const developer=me?.isDeveloper===true&&me?.role==="developer";
 if(developer)applyMaintenanceScreen(false);
 else if(maintenanceActive){applyMaintenanceScreen(true);return;}
 $("developerBadge")?.classList.toggle("hidden",!developer);
 $("developerConsoleButton")?.classList.toggle("hidden",!developer);
 profileSetupActive=false;
 $("profileSetup").classList.add("hidden");
 $("auth").classList.add("hidden");
 const profilePage=document.querySelector('.wc-category-page[data-category="profile"]');
 const profileForm=$("profileSettingsForm");
 if(profilePage&&profileForm&&profileForm.parentElement!==profilePage)profilePage.append(profileForm);
 $("saveProfile").textContent="Save profile changes";
 $("app").classList.remove("hidden");
 setupWorldCallSocialBar();
 if("Notification" in window&&Notification.permission==="granted")registerWorldCallPush();
 loadContacts();
 loadFriendNicknames();
 loadConversations();
 loadGroups();
 loadSpaces();
 loadPlayTogether();
 $("welcome").textContent=me.name;
 $("profileUsernameLabel").textContent="@"+(me.username||("player_"+me.number));
 $("myNumber").textContent=me.number;
 applyProfileTheme(me.theme);
 renderProfileAvatar();
 applyRoomPreferences();
 const invited=new URLSearchParams(location.search).get("friend");
 if(/^\d{8}$/.test(invited||"")&&invited!==me.number){
  $("dial").value=invited;
  setState("Invite link opened. Start a meeting when ready.");
 }
}

/* WorldCall global search, live presence and opt-in generic desktop notifications. */
let worldCallPresence = new Map();
let globalSearchTimer = null;
function renderPresenceCount(){
 const count=[...worldCallPresence.values()].filter(item=>item.status!=="Offline").length;
 const node=$("presenceCount");if(node)node.textContent=count+" online";
}
socket.on("presence-snapshot",items=>{
 worldCallPresence=new Map((Array.isArray(items)?items:[]).map(item=>[String(item.number),item]));
 renderPresenceCount();
});
socket.on("presence-update",item=>{
 if(!item?.number||String(item.number)===String(me?.number||""))return;
 if(item.status==="Offline")worldCallPresence.delete(String(item.number));
 else worldCallPresence.set(String(item.number),item);
 renderPresenceCount();
});
function renderGlobalSearchResults(results,query){
 const root=$("globalSearchResults");if(!root)return;
 root.replaceChildren();root.classList.remove("hidden");
 if(!results.length){
  const empty=document.createElement("div");empty.className="wc-search-empty";
  empty.textContent="No matching chats, groups or Spaces found for “"+query+"”.";
  root.append(empty);return;
 }
 results.forEach(result=>{
  const button=document.createElement("button");button.type="button";button.className="wc-search-result";
  const title=document.createElement("b");title.textContent=result.title||"WorldCall";
  const presence=worldCallPresence.get(result.targetId);
  const meta=document.createElement("small");
  meta.textContent=result.subtitle+(result.kind==="direct"?(presence?" · "+presence.status:" · Offline"):"");
  const snippet=document.createElement("em");snippet.textContent=result.snippet||"";
  button.append(title,meta,snippet);
  button.onclick=()=>{
   root.classList.add("hidden");$("globalSearch").value="";
   if(result.kind==="direct")openDirectChat(result.targetId,result.title);
   else if(result.kind==="group")openGroupChat(result.targetId,result.title,result.memberCount);
   else if(result.kind==="space")openSpaceChannel(
    {id:result.targetId,name:result.title,role:result.spaceRole||"member"},
    {id:result.channelId,name:String(result.subtitle||"").replace("#","").trim()}
   );
  };
  root.append(button);
 });
}
function runGlobalSearch(query){
 const term=String(query||"").trim();
 if(term.length<2){$("globalSearchResults")?.classList.add("hidden");return;}
 socket.timeout(10000).emit("global-search",{query:term},(error,result)=>{
  if(error||!result?.ok){
   const root=$("globalSearchResults");if(root){root.replaceChildren();const note=document.createElement("div");note.className="wc-search-empty";note.textContent=result?.error||"Search is temporarily unavailable.";root.append(note);root.classList.remove("hidden");}
   return;
  }
  if($("globalSearch")?.value.trim()===term)renderGlobalSearchResults(result.results||[],term);
 });
}
function notifyWorldCallMessage(tag,body="You have a new message."){
 if(localStorage.getItem("worldcall_notifications_enabled")!=="true"||document.visibilityState!=="hidden")return;
 if(!("Notification"in window)||Notification.permission!=="granted")return;
 try{
  const notification=new Notification("WorldCall",{body:String(body||"You have a new message."),tag:"worldcall-"+String(tag||"message")});
  notification.onclick=()=>{window.focus();notification.close();};
 }catch(error){}
}
async function registerWorldCallPush(){
 if(!("serviceWorker"in navigator)||!("PushManager"in window))return {ok:false,message:"This browser does not support background call alerts."};
 try{
  const config=await fetch("/api/push-config",{cache:"no-store"}).then(r=>r.json());
  if(!config.enabled||!config.publicKey)return {ok:false,message:"The server's push-notification keys still need configuration."};
  const registration=await navigator.serviceWorker.register("/service-worker.js");
  await navigator.serviceWorker.ready;
  const key=Uint8Array.from(atob(config.publicKey.replace(/-/g,"+").replace(/_/g,"/")),c=>c.charCodeAt(0));
  let subscription=await registration.pushManager.getSubscription();
  if(!subscription)subscription=await registration.pushManager.subscribe({userVisibleOnly:true,applicationServerKey:key});
  const result=await new Promise(resolve=>socket.timeout(10000).emit("register-push-subscription",{subscription:subscription.toJSON()},(error,data)=>resolve(error?{ok:false,error:"WorldCall did not respond."}:data||{ok:false,error:"Device registration failed."})));
  if(!result?.ok)return {ok:false,message:result?.error||"Device registration failed."};
  return {ok:true};
 }catch(error){return {ok:false,message:error.message||"Could not register this device."};}
}
if("serviceWorker"in navigator)navigator.serviceWorker.register("/service-worker.js").catch(()=>{});
function setupWorldCallSocialBar(){
 const bar=$("worldCallTopTools");if(!bar||!me)return;
 bar.classList.remove("hidden");
 const search=$("globalSearch");
 search.oninput=()=>{
  clearTimeout(globalSearchTimer);
  globalSearchTimer=setTimeout(()=>runGlobalSearch(search.value),260);
 };
 search.onkeydown=event=>{if(event.key==="Escape")$("globalSearchResults").classList.add("hidden");};
 const savedPresence=localStorage.getItem("worldcall_presence")||"Available";
 $("presenceSelect").value=["Available","Busy","Away","Gaming"].includes(savedPresence)?savedPresence:"Available";
 $("presenceSelect").onchange=()=>{
  const status=$("presenceSelect").value;localStorage.setItem("worldcall_presence",status);
  socket.timeout(6000).emit("set-presence",{status},(error,result)=>{if(error||!result?.ok)setState(result?.error||"Presence could not be updated.");});
 };
 socket.emit("load-presence");
 socket.timeout(6000).emit("set-presence",{status:$("presenceSelect").value},()=>{});
 const alerts=$("notificationToggle");
 alerts.checked=localStorage.getItem("worldcall_notifications_enabled")==="true";
 alerts.onchange=()=>{
  if(alerts.checked&&(!("Notification"in window)||Notification.permission!=="granted")){
   alerts.checked=false;setState("Choose Enable alerts first, then allow notifications in your browser.");return;
  }
  localStorage.setItem("worldcall_notifications_enabled",String(alerts.checked));
 };
 $("enableNotifications").onclick=async()=>{
  if(!("Notification"in window)){setState("This browser does not support desktop notifications.");return;}
  try{
   const permission=await Notification.requestPermission();
   if(permission==="granted"){
    alerts.checked=true;localStorage.setItem("worldcall_notifications_enabled","true");
    const pushResult=await registerWorldCallPush();
    setState(pushResult.ok?"WorldCall call notifications are enabled on this device.":"Browser alerts enabled. "+pushResult.message);
   } else setState("Notifications were not enabled. You can change browser permissions later.");
  }catch(error){setState("Your browser could not enable notifications.");}
 };
}

function finishAuthentication(user,password){
 me=user;
 window.dispatchEvent(new CustomEvent("worldcall:authenticated",{detail:{number:String(user?.number||"")}}));
 authPassword=password;
 pendingSignupEmail="";
 pendingSignupPassword="";
 friendNicknames={};
 pendingAvatarData=user.avatarData||null;
 if(user.profileComplete!==true){showProfileSetup();return;}
 enterAuthenticatedWorkspace();
}

$("signupForm").onsubmit=event=>{
 event.preventDefault();
 if(!socket.connected)return showAuthMessage("Not connected to WorldCall. Check your internet and try again.");
 const payload={
  name:$("signupName").value.trim(),
  email:$("signupEmail").value.trim(),
  dob:$("signupDob").value,
  password:$("signupPassword").value
 };
 if(!payload.dob)return showAuthMessage("Please enter your date of birth.");
 $("signupSubmit").disabled=true;
 $("signupSubmit").textContent="Sending verification…";
 showAuthMessage("Checking details and sending your email code…");
 socket.timeout(15000).emit("register",payload,(error,result)=>{
  $("signupSubmit").disabled=false;
  $("signupSubmit").textContent="Send verification code";
  if(error)return showAuthMessage("WorldCall did not respond. Please try again.");
  if(!result?.ok)return showAuthMessage(result?.error||"Could not start account creation.");
  pendingSignupEmail=result.email||payload.email;
  pendingSignupPassword=payload.password;
  $("verifyEmailLabel").textContent=pendingSignupEmail;
  $("signupForm").classList.add("hidden");
  $("verifyStep").classList.remove("hidden");
  showAuthMessage("A 6-digit code was sent to your email. It expires in 10 minutes.");
  $("verificationCode").focus();
 });
};

$("verifyForm").onsubmit=event=>{
 event.preventDefault();
 if(!pendingSignupEmail||!pendingSignupPassword)return showAuthMessage("Your signup session expired. Please start again.");
 const code=$("verificationCode").value.trim();
 $("verifySubmit").disabled=true;
 $("verifySubmit").textContent="Verifying…";
 socket.timeout(15000).emit("verify-email",{email:pendingSignupEmail,code},(error,result)=>{
  $("verifySubmit").disabled=false;
  $("verifySubmit").textContent="Verify email & create account";
  if(error)return showAuthMessage("WorldCall did not respond. Try again.");
  if(!result?.ok)return showAuthMessage(result?.error||"Email verification failed.");
  finishAuthentication(result.user,pendingSignupPassword);
  if(result.user.profileComplete===true)setState("Email verified. Your permanent WorldCall ID is ready.");
 });
};
$("resendCode").onclick=()=>{
 if(!pendingSignupEmail)return showAuthMessage("Start signup again to request a new code.");
 $("resendCode").disabled=true;
 socket.timeout(12000).emit("resend-verification",{email:pendingSignupEmail},(error,result)=>{
  $("resendCode").disabled=false;
  if(error)return showAuthMessage("Could not contact WorldCall. Try again.");
  showAuthMessage(result?.ok?result.message:(result?.error||"Could not resend the code."));
 });
};
$("changeSignupEmail").onclick=()=>{
 pendingSignupEmail="";
 pendingSignupPassword="";
 $("verifyStep").classList.add("hidden");
 $("signupForm").classList.remove("hidden");
 $("verificationCode").value="";
 showAuthMessage("You can correct your signup details and request a new code.");
};

$("forgotPassword").onclick=async()=>{
 const identifier=$("loginIdentifier").value.trim();
 if(!identifier){showAuthMessage("Enter your WorldCall ID, username or registered email first.");$("loginIdentifier").focus();return;}
 const button=$("forgotPassword");
 button.disabled=true;button.textContent="Sending reset link…";
 showAuthMessage("Requesting a secure password reset link…");
 try{
  const response=await fetch("/api/password-reset/request",{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify({identifier})});
  const result=await response.json().catch(()=>({}));
  showAuthMessage(result.message||result.error||"Could not request a reset link.");
 }catch(error){showAuthMessage("WorldCall could not contact the server. Please try again.");}
 finally{button.disabled=false;button.textContent="Forgot / Change password?";}
};
$("loginForm").onsubmit=event=>{
 event.preventDefault();
 if(!socket.connected)return showAuthMessage("Not connected to WorldCall. Check your internet and try again.");
 const identifier=$("loginIdentifier").value.trim();
 const password=$("loginPassword").value;
 if(!identifier||!password)return showAuthMessage("Enter your WorldCall ID or email and password.");
 $("loginSubmit").disabled=true;
 $("loginSubmit").textContent="Signing in…";
 socket.timeout(12000).emit("login",{identifier,password,remember:$("rememberLogin").checked},(error,result)=>{
  $("loginSubmit").disabled=false;
  $("loginSubmit").textContent="Log in";
  if(error)return showAuthMessage("WorldCall did not respond. Try again.");
  if(!result?.ok)return showAuthMessage(result?.error||"Could not sign in.");
  if($("rememberLogin").checked&&result.sessionToken)localStorage.setItem("worldcall_remember_token",result.sessionToken);
  else localStorage.removeItem("worldcall_remember_token");
  finishAuthentication(result.user,$("rememberLogin").checked?null:password);
 });
};

// The server checks age eligibility but does not save the full date of birth.
const dobInput=$("signupDob");
if(dobInput){
 const latest=new Date();
 latest.setFullYear(latest.getFullYear()-13);
 dobInput.max=[latest.getFullYear(),String(latest.getMonth()+1).padStart(2,"0"),String(latest.getDate()).padStart(2,"0")].join("-");
}

$("copy").onclick=()=>navigator.clipboard?.writeText(me.number);
function makeWorldCallInviteLink(){
 const invite=new URL("/",location.origin);
 invite.searchParams.set("friend",String(me.number));
 return invite.toString();
}
async function shareWorldCallInvite(){
 if(!me?.number)return setState("Sign in before sharing your invite.");
 const inviteLink=makeWorldCallInviteLink();
 const shareData={title:"Join me on WorldCall",text:"Open this WorldCall invite, sign in, then press Start meeting to call me.",url:inviteLink};
 try{
  if(typeof navigator.share==="function"){
   await navigator.share(shareData);
   setState("WorldCall invite shared.");
   return;
  }
  if(navigator.clipboard?.writeText){
   await navigator.clipboard.writeText(inviteLink);
   setState("Invite link copied. Send it to your friend; they can sign in and press Start meeting.");
   return;
  }
  window.prompt("Copy your WorldCall invite link:",inviteLink);
  setState("Copy the invite link and send it to your friend.");
 }catch(error){
  if(error?.name==="AbortError")return;
  try{await navigator.clipboard.writeText(inviteLink);setState("Invite link copied. Send it to your friend.");}
  catch(_){window.prompt("Copy your WorldCall invite link:",inviteLink);setState("Copy the invite link and send it to your friend.");}
 }
}
async function startCall(to){
 if(!me||(!authPassword&&!localStorage.getItem("worldcall_remember_token")))return setState("Please sign in before starting a meeting.");
 if(!socket.connected)return setState("Not connected to WorldCall server. Refresh and try again.");
 if(!/^\d{8}$/.test(to))return setState("Enter the other person's 8-digit WorldCall ID.");
 if(peer||groupCallId)return setState("End your current call before starting another.");
 if(!navigator.mediaDevices?.getUserMedia)return setState("Microphone access needs a secure browser connection. Open the https WorldCall website.");
 $("call").disabled=true;setState("Restoring your secure sign-in…");
 // Re-authenticate on this exact Socket.IO connection before asking the server to place the call.
 const savedToken=localStorage.getItem("worldcall_remember_token");
 socket.timeout(8000).emit(savedToken?"restore-session":"login",savedToken?{token:savedToken}:{number:me.number,password:authPassword},(loginErr,session)=>{
  if(loginErr||!session?.ok){
   $("call").disabled=false;
   return setState(session?.error||"Your sign-in could not be restored. Please log out and sign in again.");
  }
  me=session.user;
  setState("Checking the other person's availability…");
  socket.timeout(10000).emit("call-user",{to},async(err,r)=>{
   if(err){$("call").disabled=false;return setState("WorldCall server did not respond. Refresh and try again.");}
   if(!r?.ok){$("call").disabled=false;return setState(r?.error||"Could not start the meeting.");}
   if(r.pending){$("call").disabled=false;setState(r.pushSent>0?"The other person is offline. A call notification was sent; waiting for them to open WorldCall and respond.":"The other person is offline. The invitation is saved for 10 minutes; they will see it when they next open WorldCall.");return;}
   prepareChatSwitch(to);peer=to;updateMeetingWorkspaceLock(true);peerName=r.to?.name||"Participant";selectedChatId=to;$("chatTitle").textContent=friendDisplayName(to,peerName);localStorage.setItem("worldcall_last_peer",to);updateParticipantTiles();loadChatHistory(peer);
   try{
    setState("Allow microphone access to start the meeting…");
    await ensureLocalPeer();
    const offer=await pc.createOffer();await pc.setLocalDescription(offer);
    socket.emit("signal",{to:peer,data:{description:pc.localDescription}});
    setState("Calling… waiting for the other person to accept.");
   }catch(e){
    setState(e.name==="NotAllowedError"?"Microphone permission was blocked. Allow microphone access in browser settings.":"Could not start call: "+e.message);
    cleanup();
   }finally{$("call").disabled=false;}
  });
 });
}
let pendingIncomingSignals=[];
const ignoredIncomingCallSignals=new Set();
function hideIncomingCallPrompt(){
 stopIncomingRingtone();
 $("incomingCallPrompt").classList.add("hidden");
}
async function acceptIncomingCall(){
 const caller=incoming;
 if(!caller)return;
 if(caller.inviteId){
  const response=await new Promise(resolve=>socket.timeout(10000).emit("respond-direct-call-invite",{inviteId:caller.inviteId,accepted:true},(error,result)=>resolve(error?{ok:false,error:"WorldCall did not respond."}:result||{ok:false})));
  if(!response?.ok){setState(response?.error||"This call invitation is no longer available.");return;}
 }
 incoming=null;
 ignoredIncomingCallSignals.delete(String(caller.number));
 hideIncomingCallPrompt();
 focusMeetingWorkspace();
 prepareChatSwitch(caller.number);
 peer=String(caller.number);
 updateMeetingWorkspaceLock(true);
 peerName=caller.name||"Participant";
 selectedChatId=peer;
 $("chatTitle").textContent=friendDisplayName(peer,peerName);
 updateParticipantTiles();
 loadChatHistory(peer);
 try{
  await ensureLocalPeer();
  setState("Joining call…");
  const queued=pendingIncomingSignals.filter(item=>item.from===peer);
  pendingIncomingSignals=pendingIncomingSignals.filter(item=>item.from!==peer);
  for(const item of queued)await handlePeerSignal(item);
 }catch(error){
  socket.emit("hangup",{to:peer});
  setState(error.name==="NotAllowedError"?"Microphone permission was blocked. Allow microphone access in browser settings.":"Could not join meeting: "+error.message);
  cleanup();
 }
}
function declineIncomingCall(){
 const caller=incoming;
 if(!caller)return;
 if(caller.inviteId)socket.emit("respond-direct-call-invite",{inviteId:caller.inviteId,accepted:false},()=>{});
 incoming=null;
 ignoredIncomingCallSignals.add(String(caller.number));
 pendingIncomingSignals=pendingIncomingSignals.filter(item=>item.from!==String(caller.number));
 hideIncomingCallPrompt();
 socket.emit("hangup",{to:caller.number});
 setState("Incoming meeting declined.");
}
$("incomingCallAccept").addEventListener("click",acceptIncomingCall);
$("incomingCallDecline").addEventListener("click",declineIncomingCall);
socket.on("direct-call-accepted",async({from}={})=>{
 if(!from?.number||peer||groupCallId)return;
 const to=String(from.number);
 prepareChatSwitch(to);peer=to;updateMeetingWorkspaceLock(true);peerName=from.name||"Participant";selectedChatId=to;$("chatTitle").textContent=friendDisplayName(to,peerName);localStorage.setItem("worldcall_last_peer",to);updateParticipantTiles();loadChatHistory(peer);
 try{
  setState("Call accepted. Connecting…");
  await ensureLocalPeer();
  const offer=await pc.createOffer();await pc.setLocalDescription(offer);
  socket.emit("signal",{to:peer,data:{description:pc.localDescription}});
  setState("Calling…");
 }catch(error){setState("Could not connect the accepted call: "+error.message);cleanup();}
});
socket.on("direct-call-declined",()=>setState("The other person declined your call."));
socket.on("incoming-call",({from,inviteId}={})=>{
 if(!from?.number)return;
  notifyWorldCallMessage("incoming-call-"+from.number,"Incoming meeting from "+(from.name||"a WorldCall member")+". Open WorldCall to answer.");
 if(peer||incoming||groupCallId){socket.emit("hangup",{to:from.number});return;}
 ignoredIncomingCallSignals.delete(String(from.number));
 incoming={...from,inviteId:inviteId||null};
 playIncomingRingtone();
 $("incomingCallName").textContent=from.name||"WorldCall member";
 $("incomingCallNumber").textContent="WorldCall ID · "+from.number;
 $("incomingCallPrompt").classList.remove("hidden");
 const notificationAction=takeWorldCallNotificationAction(inviteId);
 if(notificationAction)setTimeout(()=>notificationAction==="accept"?acceptIncomingCall():declineIncomingCall(),0);
 setState("Incoming meeting from "+(from.name||from.number)+". Accept or decline the call.");
});
async function handlePeerSignal({from,data}={}){
 const sender=String(from||"");
 if(!sender||!data)return;
 if(!peer){
  if(incoming&&String(incoming.number)===sender){
   if(pendingIncomingSignals.length<80)pendingIncomingSignals.push({from:sender,data});
   return;
  }
  if(ignoredIncomingCallSignals.has(sender)){socket.emit("hangup",{to:sender});return;}
  focusMeetingWorkspace();
  prepareChatSwitch(sender);
  peer=sender;
  updateMeetingWorkspaceLock(true);
  peerName="Participant";
  selectedChatId=peer;
  $("chatTitle").textContent=friendDisplayName(peer,peerName);
  updateParticipantTiles();
  loadChatHistory(peer);
 }
 if(peer!==sender)return;
 try{
  if(data.description){
   if(!pc)await ensureLocalPeer();
   await pc.setRemoteDescription(data.description);
   await flushCandidates();
   if(data.description.type==="offer"){
    const answer=await pc.createAnswer();
    await pc.setLocalDescription(answer);
    socket.emit("signal",{to:peer,data:{description:pc.localDescription}});
   }
   if(pc.connectionState==="connected")controls(true);
  }else if(data.candidate){
   if(pc?.remoteDescription){try{await pc.addIceCandidate(data.candidate);}catch(error){console.warn("ICE candidate rejected",error);}}
   else pendingCandidates.push(data.candidate);
  }
 }catch(error){setState("Meeting connection error: "+error.message);}
}
socket.on("signal",handlePeerSignal);
socket.on("screen-share-state",({from,active,kind})=>{if(from!==peer)return;remoteShareState=active===true?{kind:kind==="camera"?"camera":"screen"}:null;renderRemoteShareState();updateParticipantTiles();updateControlUI();});
socket.on("peer-hangup",()=>{setState("The other person ended the call.");cleanup();});
socket.on("session-ended",()=>{alert("This account was signed in on another device.");location.reload();});
$("hangup").onclick=()=>{if(groupCallId){leaveWorldCallGroupCall();return;}if(peer)socket.emit("hangup",{to:peer});cleanup();setState("Call ended.");};


// WorldCall group calls: four-person peer mesh with membership-checked signalling.
let groupCallId=null,groupCallName="",groupCallLocalStream=null,groupCallCameraStream=null,groupCallPeers=new Map(),groupCallMuted=false,groupCallCameraOn=false;
function ensureGroupCallPanel(){
 const card=document.querySelector(".room-card");
 if(!card||$("groupCallPanel"))return;
 const panel=document.createElement("section");panel.id="groupCallPanel";panel.className="wc-group-call-panel";
 panel.innerHTML='<div class="wc-group-call-head"><div><small>WORLDCALL GROUP VOICE</small><h3>Bring your group into the room</h3><p>Start a live audio/video call from one of your existing group chats.</p></div><span id="groupCallBadge">READY · 4 MAX</span></div><div class="wc-group-call-join"><label for="groupCallId">GROUP ID</label><input id="groupCallId" inputmode="numeric" maxlength="18" placeholder="Enter group ID"><button id="groupCallUseSelected" type="button" class="wc-group-call-primary">Use open group</button><button id="groupCallJoin" type="button" class="wc-group-call-primary">Join group call ↗</button></div><div id="groupCallActivePanel" class="hidden"><div class="wc-group-call-live"><span><i></i> LIVE GROUP CALL</span><b id="groupCallTitle"></b></div><div id="groupCallTiles" class="wc-group-call-tiles"></div><div class="wc-group-call-controls"><button id="groupCallMute" type="button">Mute microphone</button><button id="groupCallCamera" type="button">Turn camera on</button><button id="groupCallShare" type="button">Share screen</button><button id="groupCallLeave" type="button" class="wc-group-call-end">Leave group call</button></div></div><p id="groupCallStatus" class="wc-group-call-status" role="status">Choose a group chat ID to start or join its call.</p>';
 card.insertBefore(panel,card.querySelector(".stage"));
 $("groupCallUseSelected").onclick=()=>{if(!selectedGroupId){groupCallStatus("Open a group chat first, then use its group ID here.");return;} $("groupCallId").value=String(selectedGroupId);groupCallStatus("Ready to join "+(selectedGroupName||"your open group")+".");};
 $("groupCallJoin").onclick=()=>startWorldCallGroupCall($("groupCallId").value.trim());
 $("groupCallMute").onclick=toggleWorldCallGroupMute;
 $("groupCallCamera").onclick=toggleWorldCallGroupCamera;
 $("groupCallShare").onclick=toggleWorldCallGroupScreenShare;
 $("groupCallLeave").onclick=leaveWorldCallGroupCall;
}
function groupCallStatus(message){const node=$("groupCallStatus");if(node)node.textContent=message;}
function groupCallTile(number,name,local=false){
 const root=$("groupCallTiles");if(!root)return null;
 let tile=root.querySelector('[data-group-call-user="'+number+'"]');
 if(tile)return tile;
 tile=document.createElement("article");tile.className="wc-group-call-tile";tile.dataset.groupCallUser=number;
 const video=document.createElement("video");video.autoplay=true;video.playsInline=true;video.muted=true;
 const audio=document.createElement("audio");audio.autoplay=true;
 const placeholder=document.createElement("div");placeholder.className="wc-group-call-avatar";placeholder.textContent=String(name||"WC").slice(0,1).toUpperCase();
 const caption=document.createElement("b");caption.textContent=(local?"You · ":"")+String(name||"Participant");
 tile.append(video,audio,placeholder,caption);root.append(tile);
 return tile;
}
function createWorldCallGroupPeer(number,name,initiator){
 if(groupCallPeers.has(number))return groupCallPeers.get(number);
 const connection=new RTCPeerConnection(rtcConfig);
 groupCallLocalStream?.getAudioTracks().forEach(track=>connection.addTrack(track,groupCallLocalStream));
 // A participant who joins while camera/screen sharing is already active must
 // receive that existing video track in the initial SDP negotiation.
 const activeVideoStream=groupCallScreenStream||groupCallCameraStream;
 const activeVideoTrack=activeVideoStream?.getVideoTracks()[0]||null;
 const videoSender=activeVideoTrack
  ? connection.addTrack(activeVideoTrack,activeVideoStream)
  : connection.addTransceiver("video",{direction:"sendrecv"}).sender;
 const state={pc:connection,name,videoSender,remoteStream:new MediaStream(),candidateQueue:[]};
 groupCallPeers.set(number,state);
 connection.ontrack=event=>{
  const tile=groupCallTile(number,name,false),video=tile?.querySelector("video"),audio=tile?.querySelector("audio");
  const stream=event.streams?.[0]||state.remoteStream;
  if(!event.streams?.[0]&&!state.remoteStream.getTracks().some(track=>track.id===event.track.id))state.remoteStream.addTrack(event.track);
  if(event.track.kind==="audio"&&audio){audio.srcObject=stream;audio.play().catch(()=>{});}
  if(event.track.kind==="video"&&video){video.srcObject=stream;video.play().catch(()=>{});tile.querySelector(".wc-group-call-avatar").classList.add("hidden");}
 };
 connection.onicecandidate=event=>{
  if(event.candidate&&groupCallId)socket.emit("group-call-signal",{groupId:groupCallId,to:number,data:{candidate:event.candidate}});
 };
 connection.onconnectionstatechange=()=>{
  if(["failed","closed"].includes(connection.connectionState))removeWorldCallGroupPeer(number);
 };
 if(initiator){
  connection.createOffer().then(offer=>connection.setLocalDescription(offer)).then(()=>socket.emit("group-call-signal",{groupId:groupCallId,to:number,data:{description:connection.localDescription}})).catch(error=>groupCallStatus("Could not connect to "+name+": "+error.message));
 }
 return state;
}
async function startWorldCallGroupCall(groupId){
 if(!me||!socket.connected)return groupCallStatus("Sign in and reconnect before joining a group call.");
 if(peer||groupCallId)return groupCallStatus("End your current call before joining another.");
 if(!navigator.mediaDevices?.getUserMedia)return groupCallStatus("Microphone access requires a secure HTTPS connection.");
 if(!/^(?:[1-9][0-9]{0,17}|party:[1-9][0-9]{0,17})$/.test(String(groupId||"")))return groupCallStatus("Enter a valid group or gaming party ID.");
 $("groupCallJoin").disabled=true;groupCallStatus("Checking group membership and microphone access…");
 try{
  groupCallLocalStream=await getMic();
  socket.timeout(10000).emit("group-call-join",{groupId},async(error,result)=>{
   if(error||!result?.ok){
    groupCallLocalStream?.getTracks().forEach(track=>track.stop());groupCallLocalStream=null;
    $("groupCallJoin").disabled=false;return groupCallStatus(result?.error||"WorldCall did not respond. Try again.");
   }
   groupCallId=String(result.group.id);groupCallName=result.group.name;groupCallMuted=false;groupCallCameraOn=false;
   updateMeetingWorkspaceLock(true);
   $("groupCallId").value=groupCallId;$("groupCallJoin").classList.add("hidden");
   $("groupCallActivePanel").classList.remove("hidden");$("groupCallTitle").textContent=groupCallName;
   $("groupCallBadge").textContent="LIVE · "+result.participants.length+"/4";
   groupCallTile(me.number,me.name,true);
   for(const item of result.peers||[])createWorldCallGroupPeer(String(item.number),item.name,true);
   groupCallStatus("Connected to the group room. Share the group ID only with members.");
   $("groupCallMute").textContent="Mute microphone";$("groupCallCamera").textContent="Turn camera on";
   setState("Group call active · "+groupCallName);window.wcRefreshPartyVoiceControls?.();
  });
 }catch(error){
  groupCallLocalStream?.getTracks().forEach(track=>track.stop());groupCallLocalStream=null;
  $("groupCallJoin").disabled=false;
  groupCallStatus(error.name==="NotAllowedError"?"Microphone permission was blocked. Allow it in browser settings.":"Could not start group call: "+error.message);
 }
}
function toggleWorldCallGroupMute(){
 if(!groupCallId||!groupCallLocalStream)return;
 groupCallMuted=!groupCallMuted;groupCallLocalStream.getAudioTracks().forEach(track=>track.enabled=!groupCallMuted);
 $("groupCallMute").textContent=groupCallMuted?"Unmute microphone":"Mute microphone";
 $("groupCallMute").classList.toggle("active",groupCallMuted);
}
async function toggleWorldCallGroupCamera(){
 if(!groupCallId)return;
 if(groupCallCameraOn){
  groupCallCameraStream?.getTracks().forEach(track=>track.stop());groupCallCameraStream=null;groupCallCameraOn=false;
  for(const state of groupCallPeers.values())await state.videoSender.replaceTrack(null);
  const tile=$("groupCallTiles")?.querySelector('[data-group-call-user="'+me.number+'"]');
  if(tile){tile.querySelector("video").srcObject=null;tile.querySelector(".wc-group-call-avatar").classList.remove("hidden");}
  $("groupCallCamera").textContent="Turn camera on";$("groupCallCamera").classList.remove("active");return;
 }
 try{
  groupCallCameraStream=await navigator.mediaDevices.getUserMedia({video:{facingMode:"user"},audio:false});
  const track=groupCallCameraStream.getVideoTracks()[0];if(!track)throw new Error("No camera was found.");
  for(const state of groupCallPeers.values())await state.videoSender.replaceTrack(track);
  groupCallCameraOn=true;
  const tile=groupCallTile(me.number,me.name,true),video=tile.querySelector("video");
  video.srcObject=groupCallCameraStream;video.play().catch(()=>{});tile.querySelector(".wc-group-call-avatar").classList.add("hidden");
  $("groupCallCamera").textContent="Turn camera off";$("groupCallCamera").classList.add("active");
 }catch(error){groupCallStatus(error.name==="NotAllowedError"?"Camera permission was blocked. Allow camera access in browser settings.":"Camera could not be started: "+error.message);}
}
let groupCallScreenStream=null;
async function toggleWorldCallGroupScreenShare(){
 if(!groupCallId)return;
 if(groupCallScreenStream){
  const cameraTrack=groupCallCameraOn?groupCallCameraStream?.getVideoTracks()[0]||null:null;
  for(const state of groupCallPeers.values())await state.videoSender.replaceTrack(cameraTrack);
  groupCallScreenStream.getTracks().forEach(track=>track.stop());groupCallScreenStream=null;
  const localTile=$("groupCallTiles")?.querySelector('[data-group-call-user="'+me.number+'"]');
  if(localTile){const video=localTile.querySelector("video");video.srcObject=groupCallCameraOn?groupCallCameraStream:null;if(!groupCallCameraOn)localTile.querySelector(".wc-group-call-avatar").classList.remove("hidden");}
  $("groupCallShare").textContent="Share screen";$("groupCallShare").classList.remove("active");
  groupCallStatus("Screen sharing stopped.");return;
 }
 if(!navigator.mediaDevices?.getDisplayMedia)return groupCallStatus("Screen sharing is not supported in this browser. Try Chrome or Edge on desktop.");
 try{
  const stream=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:{ideal:15,max:30}},audio:false});
  const track=stream.getVideoTracks()[0];if(!track)throw new Error("No screen video track was selected.");
  for(const state of groupCallPeers.values())await state.videoSender.replaceTrack(track);
  groupCallScreenStream=stream;
  const localTile=groupCallTile(me.number,me.name,true),video=localTile.querySelector("video");
  video.srcObject=stream;video.play().catch(()=>{});localTile.querySelector(".wc-group-call-avatar").classList.add("hidden");
  $("groupCallShare").textContent="Stop sharing";$("groupCallShare").classList.add("active");
  track.onended=()=>{if(groupCallScreenStream)toggleWorldCallGroupScreenShare();};
  groupCallStatus("Your screen is being shared with the group. Browser audio sharing is not included.");
 }catch(error){groupCallStatus(error.name==="NotAllowedError"||error.name==="AbortError"?"Screen sharing was cancelled.":"Could not share your screen: "+error.message);}
}
function removeWorldCallGroupPeer(number){
 const state=groupCallPeers.get(number);if(state){state.pc.close();groupCallPeers.delete(number);}
 const tile=$("groupCallTiles")?.querySelector('[data-group-call-user="'+number+'"]');tile?.remove();
 if($("groupCallBadge")&&groupCallId)$("groupCallBadge").textContent="LIVE · "+(groupCallPeers.size+1)+"/4";
}
function leaveWorldCallGroupCall(){
 if(!groupCallId)return;
 if(groupCallScreenStream){groupCallScreenStream.getTracks().forEach(track=>track.stop());groupCallScreenStream=null;}
 const id=groupCallId;socket.emit("group-call-leave",{groupId:id});
 for(const number of [...groupCallPeers.keys()])removeWorldCallGroupPeer(number);
 groupCallLocalStream?.getTracks().forEach(track=>track.stop());groupCallCameraStream?.getTracks().forEach(track=>track.stop());
 groupCallLocalStream=null;groupCallCameraStream=null;groupCallId=null;groupCallName="";groupCallMuted=false;groupCallCameraOn=false;
 $("groupCallTiles")?.replaceChildren();$("groupCallActivePanel")?.classList.add("hidden");$("groupCallJoin")?.classList.remove("hidden");
 $("groupCallJoin").disabled=false;$("groupCallMute")?.classList.remove("active");$("groupCallCamera")?.classList.remove("active");
 updateMeetingWorkspaceLock(false);groupCallStatus("You left the group call.");setState("Group call ended.");window.wcRefreshPartyVoiceControls?.();
}
socket.on("group-call-peer-joined",data=>{
 if(!groupCallId||String(data?.groupId)!==groupCallId||!data.participant)return;
 groupCallTile(String(data.participant.number),data.participant.name,false);
 const participantCount=$("groupCallTiles")?.querySelectorAll("[data-group-call-user]").length||1;
 if($("groupCallBadge"))$("groupCallBadge").textContent="LIVE · "+participantCount+"/4";
 groupCallStatus((data.participant.name||"A member")+" joined the group call.");window.wcRefreshPartyVoiceControls?.();
});
socket.on("group-call-peer-left",data=>{
 if(!groupCallId||String(data?.groupId)!==groupCallId)return;
 removeWorldCallGroupPeer(String(data.number));groupCallStatus("A participant left the group call.");window.wcRefreshPartyVoiceControls?.();
});
socket.on("group-call-signal",async({groupId,from,data}={})=>{
 if(!groupCallId||String(groupId)!==groupCallId||!from||!data)return;
 try{
  let state=groupCallPeers.get(String(from));
  if(!state)state=createWorldCallGroupPeer(String(from),"Group member",false);
  const connection=state.pc;
  if(data.description){
   await connection.setRemoteDescription(data.description);
   for(const candidate of state.candidateQueue.splice(0)){try{await connection.addIceCandidate(candidate);}catch(error){}}
   if(data.description.type==="offer"){
    const answer=await connection.createAnswer();await connection.setLocalDescription(answer);
    socket.emit("group-call-signal",{groupId:groupCallId,to:String(from),data:{description:connection.localDescription}});
   }
  }else if(data.candidate){
   if(connection.remoteDescription)await connection.addIceCandidate(data.candidate);
   else state.candidateQueue.push(data.candidate);
  }
 }catch(error){groupCallStatus("A participant connection needs to be retried: "+error.message);}
});
ensureGroupCallPanel();

// Private Personal calls: LiveKit SFU, invitations, and participant controls.
let privateCallLiveRoom=null,privateCallRoomId=null,privateCallMuted=false,privateCallCameraOn=false,privateCallScreenOn=false;
function privateCallStatus(message){const node=$("privateCallStatus");if(node)node.textContent=message;setState(message);}
function ensurePrivateCallPanel(){
 const stage=$("stageWelcome");if(!stage||$("privateCallPanel"))return;
 const panel=document.createElement("section");panel.id="privateCallPanel";panel.className="wc-private-call-panel wc-private-call-inline";
 panel.innerHTML='<button id="privateCallExpand" class="wc-private-call-expand" type="button" aria-expanded="false">＋ Add more people to this private call</button><div id="privateCallMultiOptions" class="hidden"><div class="wc-private-call-head"><div><small>PRIVATE CALL · MULTI-PERSON</small><h3>Invite multiple WorldCall IDs</h3><p>Enter IDs separated by commas. Everyone who accepts can speak and turn on their camera.</p></div><span>UP TO 100</span></div><div class="wc-private-call-invite"><label for="privateCallIds">WORLDCALL IDs</label><textarea id="privateCallIds" rows="2" maxlength="1100" placeholder="12345678, 87654321"></textarea><button id="privateCallStart" type="button">Start private group call ↗</button></div></div><div id="privateCallIncoming" class="wc-private-call-incoming" aria-live="polite"></div><div id="privateCallActive" class="hidden"><div class="wc-private-call-live"><b id="privateCallTitle">Private call</b><span id="privateCallCount">1/100 participants</span></div><div id="privateCallTiles" class="wc-private-call-tiles"></div><div id="privateCallRoster" class="wc-private-call-roster"></div><div class="wc-private-call-controls"><button id="privateCallMute" type="button">Mute microphone</button><button id="privateCallCamera" type="button">Turn camera on</button><button id="privateCallScreen" type="button">Share screen</button><button id="privateCallLeave" type="button" class="wc-private-call-end">Leave call</button></div></div><p id="privateCallStatus" class="wc-private-call-status" role="status">Use Start meeting for one person, or add more people here.</p>';
 const inviteHelp=$("inviteHelp");(inviteHelp||stage.lastElementChild)?.insertAdjacentElement("afterend",panel);
 $("privateCallExpand").onclick=()=>{const options=$("privateCallMultiOptions"),open=options.classList.toggle("hidden")===false;$("privateCallExpand").setAttribute("aria-expanded",String(open));$("privateCallExpand").textContent=open?"− Hide multiple people":"＋ Add more people to this private call";};
 $("privateCallStart").onclick=startPrivateCall;$("privateCallMute").onclick=togglePrivateCallMute;
 $("privateCallCamera").onclick=togglePrivateCallCamera;$("privateCallScreen").onclick=togglePrivateCallScreen;$("privateCallLeave").onclick=leavePrivateCall;
}
function privateCallTile(identity,name){
 const root=$("privateCallTiles");if(!root)return null;
 let tile=root.querySelector('[data-private-call-user="'+CSS.escape(String(identity))+'"]');if(tile)return tile;
 tile=document.createElement("article");tile.className="wc-private-call-tile";tile.dataset.privateCallUser=String(identity);
 const caption=document.createElement("b");caption.textContent=(String(identity)===String(me?.number)?"You · ":"")+String(name||"Participant");
 const avatar=document.createElement("span");avatar.className="wc-private-call-avatar";avatar.textContent=String(name||"WC").slice(0,1).toUpperCase();
 tile.append(avatar,caption);root.append(tile);return tile;
}
function renderPrivateCallRoster(participants){
 const list=Array.isArray(participants)?participants:[];$("privateCallCount").textContent=list.length+"/100 participants";
 $("privateCallRoster").textContent="In this call: "+list.map(p=>p.name+" ("+p.number+")").join(" · ");
 list.forEach(p=>privateCallTile(p.number,p.name));
}
async function connectPrivateCall(data){
 const sdk=window.LivekitClient;if(!sdk?.Room)throw new Error("LiveKit video service did not load. Refresh WorldCall and try again.");
 const room=new sdk.Room({adaptiveStream:true,dynacast:true});privateCallLiveRoom=room;privateCallRoomId=data.roomId;
 privateCallMuted=false;privateCallCameraOn=false;privateCallScreenOn=false;$("privateCallActive").classList.remove("hidden");
 $("privateCallStart").disabled=true;$("privateCallTiles").replaceChildren();privateCallTile(me.number,me.name);
 room.on(sdk.RoomEvent.TrackSubscribed,(track,publication,participant)=>{
  const tile=privateCallTile(participant.identity,participant.name||participant.identity),element=track.attach();element.autoplay=true;element.playsInline=true;
  if(track.kind==="video"){element.classList.add("wc-private-call-video");tile.querySelector(".wc-private-call-avatar")?.classList.add("hidden");}
  tile.insertBefore(element,tile.querySelector("b"));
 });
 room.on(sdk.RoomEvent.TrackUnsubscribed,track=>track.detach().forEach(element=>element.remove()));
 room.on(sdk.RoomEvent.ParticipantDisconnected,participant=>$("privateCallTiles").querySelector('[data-private-call-user="'+CSS.escape(participant.identity)+'"]')?.remove());
 room.on(sdk.RoomEvent.LocalTrackPublished,publication=>{
  if(publication.track){const tile=privateCallTile(me.number,me.name),element=publication.track.attach();element.autoplay=true;element.playsInline=true;element.muted=true;element.classList.add("wc-private-call-video");tile.insertBefore(element,tile.querySelector("b"));tile.querySelector(".wc-private-call-avatar")?.classList.add("hidden");}
 });
 await room.connect(data.url,data.token);await room.localParticipant.setMicrophoneEnabled(true);
 renderPrivateCallRoster(data.participants||[{number:me.number,name:me.name}]);updateMeetingWorkspaceLock(true);
 privateCallStatus("Connected. Your microphone is on; camera and screen sharing are off until enabled.");
}
async function startPrivateCall(){
 if(!me||!socket.connected)return privateCallStatus("Sign in and reconnect before starting a private call.");
 if(peer||groupCallId||privateCallLiveRoom)return privateCallStatus("End your current call before starting another.");
 const ids=String($("privateCallIds").value||"").split(/[,\s;]+/).map(x=>x.trim()).filter(Boolean);
 if(!ids.length||ids.length>99||ids.some(id=>!/^\d{8}$/.test(id)||id===String(me.number))||new Set(ids).size!==ids.length)
  return privateCallStatus("Enter 1–99 unique 8-digit IDs, separated by commas. Do not include your own ID.");
 $("privateCallStart").disabled=true;privateCallStatus("Checking IDs and sending invitations…");
 socket.timeout(15000).emit("private-call-start",{ids},async(error,result)=>{
  if(error||!result?.ok){$("privateCallStart").disabled=false;return privateCallStatus(result?.error||"WorldCall did not respond. Try again.");}
  try{await connectPrivateCall(result);}catch(e){socket.emit("private-call-leave",{roomId:result.roomId});$("privateCallStart").disabled=false;privateCallStatus("Could not connect to the call: "+e.message);}
 });
}
function takeWorldCallNotificationAction(inviteId){
 const params=new URLSearchParams(location.search);
 if(!inviteId||params.get("inviteId")!==String(inviteId))return null;
 const action=params.get("wcAction");
 if(action!=="accept"&&action!=="decline")return null;
 params.delete("inviteId");params.delete("wcAction");
 const query=params.toString();
 history.replaceState(null,"",location.pathname+(query?"?"+query:"")+location.hash);
 return action;
}
function showPrivateCallInvitation(invite){
 playIncomingRingtone();
 const root=$("privateCallIncoming");if(!root)return null;
 const card=document.createElement("div");card.className="wc-private-call-invite-card";
 const copy=document.createElement("p");copy.textContent=(invite.from?.name||"A WorldCall member")+" ("+(invite.from?.number||"")+") invited you to a private call.";
 const accept=document.createElement("button");accept.type="button";accept.textContent="Accept";
 const decline=document.createElement("button");decline.type="button";decline.textContent="Decline";
 accept.onclick=()=>respondPrivateCallInvite(invite.inviteId,true,card,accept,decline);
 decline.onclick=()=>respondPrivateCallInvite(invite.inviteId,false,card,accept,decline);
 card.append(copy,accept,decline);root.append(card);return card;
}
function respondPrivateCallInvite(inviteId,accepted,card,accept,decline){
 stopIncomingRingtone();
 if(accepted&&(peer||groupCallId||privateCallLiveRoom)){privateCallStatus("End your current call before accepting this invitation.");return;}
 accept.disabled=true;decline.disabled=true;
 socket.timeout(15000).emit("private-call-respond",{inviteId,accepted},async(error,result)=>{
  if(error||!result?.ok){accept.disabled=false;decline.disabled=false;privateCallStatus(result?.error||"The invitation could not be answered.");return;}
  card.remove();if(!accepted){privateCallStatus("Invitation declined.");return;}
  try{await connectPrivateCall(result);}catch(e){socket.emit("private-call-leave",{roomId:result.roomId});privateCallStatus("Could not join the call: "+e.message);}
 });
}
async function togglePrivateCallMute(){if(!privateCallLiveRoom)return;privateCallMuted=!privateCallMuted;await privateCallLiveRoom.localParticipant.setMicrophoneEnabled(!privateCallMuted);$("privateCallMute").textContent=privateCallMuted?"Unmute microphone":"Mute microphone";}
async function togglePrivateCallCamera(){
 if(!privateCallLiveRoom)return;
 try{privateCallCameraOn=!privateCallCameraOn;await privateCallLiveRoom.localParticipant.setCameraEnabled(privateCallCameraOn);$("privateCallCamera").textContent=privateCallCameraOn?"Turn camera off":"Turn camera on";}
 catch(error){privateCallCameraOn=false;privateCallStatus("Camera could not be started: "+error.message);}
}
async function togglePrivateCallScreen(){
 if(!privateCallLiveRoom)return;
 try{privateCallScreenOn=!privateCallScreenOn;await privateCallLiveRoom.localParticipant.setScreenShareEnabled(privateCallScreenOn);$("privateCallScreen").textContent=privateCallScreenOn?"Stop sharing":"Share screen";}
 catch(error){privateCallScreenOn=false;privateCallStatus("Screen sharing could not start: "+error.message);}
}
function leavePrivateCall(){
 if(!privateCallLiveRoom&&!privateCallRoomId)return;const roomId=privateCallRoomId;socket.emit("private-call-leave",{roomId});
 privateCallLiveRoom?.disconnect();privateCallLiveRoom=null;privateCallRoomId=null;$("privateCallActive").classList.add("hidden");
 $("privateCallTiles").replaceChildren();$("privateCallStart").disabled=false;$("privateCallMute").textContent="Mute microphone";
 $("privateCallCamera").textContent="Turn camera on";$("privateCallScreen").textContent="Share screen";
 privateCallMuted=false;privateCallCameraOn=false;privateCallScreenOn=false;updateMeetingWorkspaceLock(false);privateCallStatus("You left the private call.");
}
socket.on("private-call-invitation",invite=>{
 const card=showPrivateCallInvitation(invite);
 const action=takeWorldCallNotificationAction(invite?.inviteId);
 if(action&&card){
  const buttons=card.querySelectorAll("button");
  setTimeout(()=>respondPrivateCallInvite(invite.inviteId,action==="accept",card,buttons[0],buttons[1]),0);
 }
});
socket.on("private-call-roster",({roomId,participants}={})=>{if(roomId===privateCallRoomId)renderPrivateCallRoster(participants);});
socket.on("private-call-host-left",({roomId}={})=>{if(roomId===privateCallRoomId)privateCallStatus("The call creator left. You can leave this room.");});
socket.on("private-call-invite-status",({number,status}={})=>privateCallStatus(number+" "+status+" the invitation."));
ensurePrivateCallPanel();




function updateControlUI(){
 const active=!!peer;
 const connected=!!peer&&socket.connected&&(isCallConnected()||!!screenStream);
 $("toggleAccessPanel").classList.toggle("hidden",!active);
 $("toggleAccessPanel").classList.toggle("active",accessPanelOpen);
 $("controlPanel").classList.toggle("hidden",!active||!accessPanelOpen);
 $("requestControl").classList.toggle("hidden",pageControlGranted||pageControlRequestSent||pageControlEnabled);
 $("requestControl").disabled=!connected||pageControlRequestSent;
 $("requestControl").textContent=pageControlRequestSent?"Request sent…":"Request pointer permission";
 $("approveControl").classList.toggle("hidden",!pageControlRequested);
 $("approveControl").disabled=!connected;
 $("denyControl").classList.toggle("hidden",!pageControlRequested);
 $("revokeControl").classList.toggle("hidden",!pageControlEnabled);
 $("revokeControl").disabled=!connected;
 let status;
 if(!connected)status=active?"Connecting to the meeting… pointer permissions become available when media connects.":"Join a meeting to enable pointer permissions.";
 else if(pageControlEnabled)status="Pointer access is ON. The other participant can show a pointer inside this WorldCall meeting view. Revoke it any time.";
 else if(pageControlGranted)status="You have permission to show a pointer inside the other participant's WorldCall meeting view.";
 else if(pageControlRequested)status="Incoming request: allow the other participant to show a pointer inside this meeting view?";
 else if(pageControlRequestSent)status="Request delivered. Waiting for the other participant to approve…";
 else if(screenStream)status="Your screen is being shared. The other participant can request pointer permission here; approval only enables an on-stage pointer, not control of your PC.";
 else if(remoteShareState?.kind==="screen")status="The other participant is sharing their screen. Pointer permission only shows an on-stage pointer; it does not control their computer.";
 else status="Request permission to show a pointer inside the WorldCall meeting view. It never controls another person's desktop or apps.";
 $("controlStatus").textContent=status;
}
$("toggleAccessPanel").onclick=()=>{
 accessPanelOpen=!accessPanelOpen;
 updateControlUI();
 if(accessPanelOpen)$("controlPanel").scrollIntoView({behavior:"smooth",block:"nearest"});
};
function clearControlRequest(){
 if(controlRequestTimer)clearTimeout(controlRequestTimer);
 controlRequestTimer=0;pageControlRequestSent=false;
}
$("requestControl").onclick=()=>{
 if(!peer||!socket.connected||!(isCallConnected()||screenStream))return setState("Connect the meeting first, then request pointer permission.");
 pageControlGranted=false;pageControlRequestSent=true;updateControlUI();
 socket.timeout(6000).emit("page-control-request",{to:peer},(err,result)=>{
  if(!pageControlRequestSent)return;
  if(err||!result?.ok){clearControlRequest();updateControlUI();setState(result?.error||"The request could not be delivered. Check that the other person is still connected.");return;}
  setState("Request delivered. Waiting for approval on the other device.");
 });
 controlRequestTimer=setTimeout(()=>{if(pageControlRequestSent){clearControlRequest();updateControlUI();setState("No response yet. You can send the request again.");}},30000);
};
$("approveControl").onclick=()=>{
 if(!peer||!pageControlRequested||!socket.connected||!(isCallConnected()||screenStream))return;
 socket.timeout(6000).emit("page-control-response",{to:peer,approved:true},(err,result)=>{
  if(err||!result?.ok)return setState(result?.error||"Could not send approval. Try again.");
  pageControlEnabled=true;pageControlRequested=false;updateControlUI();setState("Page access approved. You can revoke it at any time.");
 });
};
$("denyControl").onclick=()=>{
 if(!peer||!pageControlRequested)return;
 socket.timeout(6000).emit("page-control-response",{to:peer,approved:false},(err,result)=>{
  if(err||!result?.ok)return setState(result?.error||"Could not send your response.");
  pageControlRequested=false;updateControlUI();setState("Request declined.");
 });
};
$("revokeControl").onclick=()=>{
 if(!peer||!pageControlEnabled)return;
 socket.timeout(6000).emit("page-control-revoke",{to:peer},(err,result)=>{
  if(err||!result?.ok)return setState(result?.error||"Could not revoke access on the other device. Try again.");
  pageControlEnabled=false;updateControlUI();$("remotePointer").classList.add("hidden");setState("Page access revoked.");
 });
};
socket.on("page-control-request",({from})=>{
 if(from!==peer||!socket.connected||!(isCallConnected()||screenStream))return;
 pageControlRequested=true;accessPanelOpen=true;updateControlUI();
 $("controlPanel").scrollIntoView({behavior:"smooth",block:"center"});
 setState("Incoming page-access request. Approve or decline in the Screen Access panel.");
});
socket.on("page-control-response",({from,approved})=>{
 if(from!==peer)return;
 clearControlRequest();pageControlGranted=!!approved;updateControlUI();
 setState(approved?"Approved. Move over the meeting stage to share your pointer.":"Your page-access request was declined.");
});
socket.on("page-control-revoke",({from})=>{
 if(from!==peer)return;
 pageControlGranted=false;pageControlRequested=false;clearControlRequest();updateControlUI();$("remotePointer").classList.add("hidden");
 setState("The other participant revoked page access.");
});
socket.on("page-control-pointer",({from,x,y})=>{
 if(from!==peer||!pageControlEnabled)return;
 const stage=document.querySelector(".stage"),marker=$("remotePointer"),rect=stage.getBoundingClientRect();
 marker.style.left=(Math.max(0,Math.min(1,x))*rect.width)+"px";
 marker.style.top=(Math.max(0,Math.min(1,y))*rect.height)+"px";
 marker.classList.remove("hidden");
 clearTimeout(controlPointerTimer);controlPointerTimer=setTimeout(()=>marker.classList.add("hidden"),1200);
});
socket.on("page-control-pointer-hide",({from})=>{
 if(from===peer)$("remotePointer").classList.add("hidden");
});
const controlStage=document.querySelector(".stage");
controlStage.addEventListener("pointermove",e=>{
 if(!pageControlGranted||!peer||!socket.connected)return;
 const now=performance.now();
 if(now-lastControlPointerAt<33)return;
 lastControlPointerAt=now;
 const r=e.currentTarget.getBoundingClientRect();
 if(!r.width||!r.height)return;
 socket.volatile.emit("page-control-pointer",{to:peer,x:(e.clientX-r.left)/r.width,y:(e.clientY-r.top)/r.height});
});
controlStage.addEventListener("pointerleave",()=>{
 if(pageControlGranted&&peer&&socket.connected)socket.emit("page-control-pointer-hide",{to:peer});
});

async function toggleLocalVideo(){
 if(!pc||!peer||pc.connectionState!=="connected")return setState("Join a connected meeting before turning on video.");
 if(screenStream)return setState("Stop screen sharing before turning on your camera.");
 if(videoEnabled){
  try{await screenSender.replaceTrack(null);}catch(e){return setState("Could not turn off video: "+e.message);}
  socket.emit("screen-share-state",{to:peer,active:false,kind:null});cameraStream?.getTracks().forEach(t=>t.stop());cameraStream=null;videoEnabled=false;
  $("localVideo").srcObject=null;$("localVideo").classList.add("hidden");$("localVideoPlaceholder").classList.remove("hidden");$("localTileCaption").textContent=(me?.name||"You")+" · Camera off";$("toggleVideo").textContent="Turn on video";$("toggleVideo").classList.remove("active");
  return setState("Your camera is off.");
 }
 try{
  const cameraId=$("cameraInput").value;
   const videoConstraints={width:{ideal:1280},height:{ideal:720},facingMode:"user"};
   if(cameraId)videoConstraints.deviceId={exact:cameraId};
   cameraStream=await navigator.mediaDevices.getUserMedia({audio:false,video:videoConstraints});
  const track=cameraStream.getVideoTracks()[0];
  await screenSender.replaceTrack(track);videoEnabled=true;socket.emit("screen-share-state",{to:peer,active:true,kind:"camera"});
  $("localVideo").srcObject=cameraStream;$("localVideo").muted=true;$("localVideo").classList.remove("hidden");$("localVideoPlaceholder").classList.add("hidden");$("localTileCaption").textContent=(me?.name||"You")+" · Camera on";$("localVideo").play().catch(()=>{});updateParticipantTiles();
  $("toggleVideo").textContent="Turn off video";$("toggleVideo").classList.add("active");
  setState("Your camera is on. Only meeting participants can see its live feed.");
 }catch(e){
  cameraStream?.getTracks().forEach(t=>t.stop());cameraStream=null;
  setState(e.name==="NotAllowedError"?"Camera permission was blocked. Allow camera access in your browser settings.":e.name==="NotFoundError"?"No camera was found on this device.":"Could not turn on camera: "+e.message);
 }
}
$("toggleVideo").onclick=toggleLocalVideo;

async function startCameraShare(){
 const camera=await navigator.mediaDevices.getUserMedia({video:{facingMode:{ideal:"environment"},width:{ideal:1280},height:{ideal:720}},audio:false});
 const track=camera.getVideoTracks()[0];
 await screenSender.replaceTrack(track);
 screenStream=camera;
 $("localShareVideo").srcObject=camera;$("localSharePreview").classList.remove("hidden");updateControlUI();
 track.onended=()=>{if(screenStream)stopScreenShare();};
 $("shareScreen").textContent="Stop sharing";
 socket.emit("screen-share-state",{to:peer,active:true,kind:"camera"});

 setState("Your phone camera is being shared. This is a camera view, not a phone-screen broadcast.");
}
$("shareScreen").onclick=async()=>{
 if(!pc||!peer)return setState("Start a call first.");
 if(pc.connectionState!=="connected")return setState("Wait until the call is fully connected.");
 if(screenStream){await stopScreenShare();return;}
 if(!screenSender)return setState("Video sharing is not ready. End the call and reconnect.");
 try{
  if(navigator.mediaDevices?.getDisplayMedia){
   try{
    const chosen=await navigator.mediaDevices.getDisplayMedia({video:{frameRate:{ideal:15,max:30}},audio:true});
    const track=chosen.getVideoTracks()[0];
    if(!track)throw new Error("No screen video track was selected.");
    await screenSender.replaceTrack(track);
    let audioShared=false;
    try{audioShared=await startScreenAudioMix(chosen);}catch(audioError){console.warn("Shared-tab audio could not be enabled",audioError);}

    screenStream=chosen;
    $("localShareVideo").srcObject=chosen;$("localSharePreview").classList.remove("hidden");updateControlUI();
    socket.emit("screen-share-state",{to:peer,active:true,kind:"screen"});
    track.onended=()=>{if(screenStream)stopScreenShare();};
    $("shareScreen").textContent="Stop sharing";
    setState(audioShared?"Screen and selected tab audio are being shared. Stop anytime.":(chosen.getAudioTracks().length?"Screen shared. Tab audio could not be connected; your microphone is still active.":"Screen shared. Choose a browser tab and enable Share tab audio to share its sound."));
    return;
   }catch(e){
    if(e.name==="NotAllowedError"||e.name==="AbortError")throw e;
    if(!isPhone())throw e;
   }
  }
  if(!isPhone())return setState("This browser doesn't support screen sharing. Try a desktop browser.");
  await startCameraShare();
 }catch(e){setState(e.name==="NotAllowedError"||e.name==="AbortError"?"Sharing was cancelled.":e.name==="NotFoundError"?"No camera was found on this device.":"Sharing unavailable: "+e.message);}
};
async function startScreenAudioMix(displayStream){
 const displayAudio=displayStream.getAudioTracks()[0];
 if(!displayAudio)return false;
 const micTrack=localStream?.getAudioTracks()[0];
 const sender=pc?.getSenders().find(item=>item.track?.kind==="audio");
 if(!micTrack||!sender)throw new Error("Your microphone audio connection is not ready.");
 const AudioContextClass=window.AudioContext||window.webkitAudioContext;
 if(!AudioContextClass)throw new Error("This browser cannot mix microphone and shared-tab audio.");
 const context=new AudioContextClass();
 try{
  const destination=context.createMediaStreamDestination();
  const micSource=context.createMediaStreamSource(new MediaStream([micTrack]));
  const displaySource=context.createMediaStreamSource(new MediaStream([displayAudio]));
  micSource.connect(destination);displaySource.connect(destination);
  await context.resume();
  const mixedTrack=destination.stream.getAudioTracks()[0];
  if(!mixedTrack)throw new Error("Could not create the shared audio stream.");
  await sender.replaceTrack(mixedTrack);
  screenAudioContext=context;screenAudioDestination=destination;screenAudioSources=[micSource,displaySource];
  return true;
 }catch(error){await context.close().catch(()=>{});throw error;}
}
async function stopScreenAudioMix(){
 if(!screenAudioContext)return;
 try{
  const sender=pc?.getSenders().find(item=>item.track?.kind==="audio");
  const micTrack=localStream?.getAudioTracks()[0];
  if(sender&&micTrack)await sender.replaceTrack(micTrack);
 }catch(error){console.warn("Could not restore microphone audio after screen sharing",error);}
 screenAudioSources.forEach(source=>{try{source.disconnect();}catch(e){}});
 screenAudioSources=[];
 screenAudioDestination?.stream.getTracks().forEach(track=>track.stop());
 const context=screenAudioContext;screenAudioContext=null;screenAudioDestination=null;
 await context.close().catch(()=>{});
}
async function stopScreenShare(){
 if(!screenStream)return;
 await stopScreenAudioMix();
 socket.emit("screen-share-state",{to:peer,active:videoEnabled,kind:videoEnabled?"camera":null});
 try{if(screenSender)await screenSender.replaceTrack(videoEnabled&&cameraStream?cameraStream.getVideoTracks()[0]:null);}catch(e){console.warn("Could not restore video track cleanly",e);}
 screenStream.getTracks().forEach(t=>t.stop());screenStream=null;
 $("localShareVideo").srcObject=null;$("localSharePreview").classList.add("hidden");updateControlUI();
 $("shareScreen").textContent="Share screen";
 setState(videoEnabled?"Screen sharing stopped. Your camera is visible again.":"Screen sharing stopped.");
}
$("remoteFullscreen").onclick=async()=>{
 const video=$("remoteVideo");
 try{
  if(!video.srcObject)return setState("No shared screen is being received yet.");
  if(document.fullscreenElement)await document.exitFullscreen();
  else await $("screenSharePanel").requestFullscreen();
 }catch(e){setState("Fullscreen is unavailable in this browser: "+e.message);}
};
$("mute").onclick=()=>{muted=!muted;localStream?.getAudioTracks().forEach(t=>t.enabled=!muted);$("mute").textContent=muted?"Unmute":"Mute";};

const contactKey=()=>me?"worldcall_contacts_"+me.number:"worldcall_contacts";
let contacts=[];
function friendDisplayName(number,fallback){return friendNicknames[String(number)]||fallback||String(number);}
function loadFriendNicknames(){
 if(!me)return;
 socket.timeout(10000).emit("load-friend-nicknames",{},(error,result)=>{
  if(error||!result?.ok)return;
  friendNicknames={};
  (result.nicknames||[]).forEach(item=>{if(item?.number&&item.nickname)friendNicknames[String(item.number)]=String(item.nickname);});
  renderContacts();if(window.wcConversationItems)renderConversations(window.wcConversationItems);
  if(selectedChatType==="direct"&&selectedChatId)$("chatTitle").textContent=friendDisplayName(selectedChatId,peerName||selectedChatId);
 });
}
function updateRenameFriendButton(){
 const button=$("renameFriend");if(!button)return;
 const show=selectedChatType==="direct"&&String(selectedChatId||"").length===8;
 button.classList.toggle("hidden",!show);
}
$("renameFriend")?.addEventListener("click",()=>{
 if(selectedChatType!=="direct"||!selectedChatId)return;
 const id=selectedChatId,current=friendNicknames[id]||"";
 const nickname=window.prompt("Set a nickname for this friend. Leave it empty to clear the nickname.",current);
 if(nickname===null)return;
 if(nickname.trim().length>30){setState("Nicknames can be up to 30 characters.");return;}
 $("renameFriend").disabled=true;
 socket.timeout(10000).emit("set-friend-nickname",{number:id,nickname},(error,result)=>{
  $("renameFriend").disabled=false;
  if(error||!result?.ok){setState(result?.error||"Could not save that nickname.");return;}
  if(result.nickname)friendNicknames[id]=result.nickname;else delete friendNicknames[id];
  renderContacts();if(window.wcConversationItems)renderConversations(window.wcConversationItems);
  $("chatTitle").textContent=friendDisplayName(id,peerName||id);
  setState(result.nickname?"Nickname saved across Personal and Gaming.":"Nickname removed.");
 });
});
function renderContacts(){
 const root=$("contactList");root.replaceChildren();
 if(!contacts.length){const p=document.createElement("p");p.className="empty-note";p.textContent="No friends added yet. Enter a WorldCall ID above.";root.append(p);return;}
 contacts.forEach(item=>{
  const id=typeof item==="string"?item:item.number;
  const name=typeof item==="string"?id:(item.name||id);
   const displayName=friendDisplayName(id,name);
  const row=document.createElement("div");row.className="contact-item";
  const label=document.createElement("span");label.textContent="◉  "+displayName+(displayName!==id?" · "+id:"");
  const call=document.createElement("button");call.textContent="Call";call.title="Call this friend";
  call.onclick=()=>{$("dial").value=id;startCall(id);};
  const chat=document.createElement("button");chat.textContent="Chat";chat.title="Open personal chat";
  chat.onclick=()=>openDirectChat(id,displayName);
   const rename=document.createElement("button");rename.textContent="✎";rename.title="Set friend nickname";rename.setAttribute("aria-label","Set nickname for "+displayName);
   rename.onclick=()=>{openDirectChat(id,displayName);$("renameFriend")?.click();};
  const del=document.createElement("button");del.textContent="×";del.title="Remove friend";
  del.onclick=()=>{contacts=contacts.filter(x=>(typeof x==="string"?x:x.number)!==id);localStorage.setItem(contactKey(),JSON.stringify(contacts));renderContacts();};
  row.append(label,chat,call,rename,del);root.append(row);
 });
}
function loadContacts(){try{contacts=JSON.parse(localStorage.getItem(contactKey())||"[]");if(!Array.isArray(contacts))contacts=[];}catch(e){contacts=[];}renderContacts();}
function addFriend(){
 const id=$("contactId").value.trim();
 if(!/^\d{8}$/.test(id))return setState("Enter a valid 8-digit WorldCall ID first.");
 if(id===me?.number)return setState("You cannot add yourself as a friend.");
 if(contacts.some(x=>(typeof x==="string"?x:x.number)===id)){ $("contactId").value="";return setState("This person is already in your contacts.");}
 setState("Checking your account and the WorldCall ID…");$("saveContact").disabled=true;$("addContact").disabled=true;
 const lookup=()=>{
  socket.timeout(8000).emit("lookup-user",{number:id},(err,result)=>{
   $("saveContact").disabled=false;$("addContact").disabled=false;
   if(err)return setState("WorldCall server did not respond. Refresh and sign in again.");
   if(!result?.ok)return setState(result?.error||"Could not find that WorldCall ID.");
   contacts.push({number:id,name:result.user.name});
   localStorage.setItem(contactKey(),JSON.stringify(contacts));renderContacts();
   $("contactId").value="";setState("Friend added: "+result.user.name);
  });
 };
 if(!socket.connected){$("saveContact").disabled=false;$("addContact").disabled=false;return setState("Reconnecting to WorldCall. Refresh and sign in again.");}
 const savedToken=localStorage.getItem("worldcall_remember_token");
 socket.timeout(8000).emit(savedToken?"restore-session":"login",savedToken?{token:savedToken}:{number:me.number,password:authPassword},(err,session)=>{
  if(err||!session?.ok){$("saveContact").disabled=false;$("addContact").disabled=false;return setState("Your login session expired. Please log out and sign in again.");}
  lookup();
 });
}
$("saveContact").onclick=addFriend;
$("addContact").onclick=()=>{$("contactId").focus();$("contactId").scrollIntoView({behavior:"smooth",block:"center"});setState("Enter your friend's 8-digit WorldCall ID, then press Add.");};
$("contactId").addEventListener("keydown",e=>{if(e.key==="Enter"){e.preventDefault();addFriend();}});
function renderConversations(items){
 window.wcConversationItems=items||[];
 const root=$("conversationList");root.replaceChildren();
 if(!items?.length){const p=document.createElement("p");p.className="empty-note";p.textContent="No messages yet. Add a contact and start a chat.";root.append(p);return;}
 items.forEach(item=>{
  const button=document.createElement("button");button.type="button";
  button.className="conversation-item"+(selectedChatId===item.number?" active":"");button.dataset.number=item.number;
  const displayName=friendDisplayName(item.number,item.name||item.number);
  const avatar=document.createElement("span");avatar.className="conversation-avatar";avatar.textContent=displayName.slice(0,1).toUpperCase();
  const copy=document.createElement("span");copy.className="conversation-copy";
  const name=document.createElement("b");name.textContent=displayName;
  const preview=document.createElement("small");preview.textContent=item.lastMessage||"Start a conversation";
  const time=document.createElement("time");time.textContent=new Date(item.at).toLocaleDateString([], {month:"short",day:"numeric"});
  copy.append(name,preview);button.append(avatar,copy,time);
  button.onclick=()=>openDirectChat(item.number,displayName);
  root.append(button);
 });
}
function loadConversations(){
 if(!me)return;
 socket.timeout(10000).emit("load-conversations",{},(err,result)=>{
  if(err||!result?.ok){setState(result?.error||"Could not load your chats.");return;}
  renderConversations(result.conversations||[]);
 });
}

function renderGroups(items){
 const root=$("groupList");root.replaceChildren();
 if(!items?.length){const empty=document.createElement("p");empty.className="empty-note";empty.textContent="Your group chats will appear here.";root.append(empty);return;}
 items.forEach(item=>{
  const button=document.createElement("button");button.type="button";
  button.className="conversation-item group-conversation-item"+(selectedChatType==="group"&&selectedGroupId===item.id?" active":"");
  button.dataset.groupId=item.id;
  const avatar=document.createElement("span");avatar.className="conversation-avatar group-avatar";avatar.textContent="✦";
  const copy=document.createElement("span");copy.className="conversation-copy";
  const name=document.createElement("b");name.textContent=item.name;
  const preview=document.createElement("small");preview.textContent=item.lastMessage||"Group created";
  const count=document.createElement("time");count.textContent=String(item.memberCount)+" members";
  copy.append(name,preview);button.append(avatar,copy,count);button.onclick=()=>openGroupChat(item.id,item.name,item.memberCount);root.append(button);
 });
}
function renderSpaces(items){
 const root=$("spaceList");root.replaceChildren();
 if(!items?.length){const empty=document.createElement("p");empty.className="empty-note";empty.textContent="Create a space for your community.";root.append(empty);return;}
 items.forEach(item=>{
  const button=document.createElement("button");button.type="button";
  button.className="conversation-item"+(selectedChatType==="space"&&selectedSpaceId===item.id?" active":"");
  button.dataset.spaceId=item.id;
  const avatar=document.createElement("span");avatar.className="conversation-avatar group-avatar";avatar.textContent="◎";
  const copy=document.createElement("span");copy.className="conversation-copy";
  const name=document.createElement("b");name.textContent=item.name;
  const meta=document.createElement("small");meta.textContent=item.memberCount+" members · "+item.role;
  copy.append(name,meta);button.append(avatar,copy);button.onclick=()=>loadSpaceChannels(item.id);root.append(button);
 });
}
function loadSpaces(){
 if(!me)return;
 socket.timeout(10000).emit("load-spaces",{},(err,result)=>{
  if(err||!result?.ok){setState(result?.error||"Spaces could not be loaded.");return;}
  renderSpaces(result.spaces||[]);
 });
}
$("newSpace").onclick=()=>{$("spaceCreatePanel").classList.toggle("hidden");$("groupCreatePanel").classList.add("hidden");if(!$("spaceCreatePanel").classList.contains("hidden"))$("spaceNameInput").focus();};
$("cancelCreateSpace").onclick=()=>{$("spaceCreatePanel").classList.add("hidden");$("spaceNameInput").value="";};
$("createSpaceConfirm").onclick=()=>{
 const name=$("spaceNameInput").value.trim();if(name.length<2)return setState("Enter a space name with at least 2 characters.");
 $("createSpaceConfirm").disabled=true;
 socket.timeout(15000).emit("create-space",{name},(err,result)=>{
  $("createSpaceConfirm").disabled=false;
  if(err||!result?.ok)return setState(result?.error||"Space could not be created.");
  $("spaceCreatePanel").classList.add("hidden");$("spaceNameInput").value="";loadSpaces();loadSpaceChannels(result.space.id);
  setState("Space created with a #general channel.");
 });
};
function loadSpaceChannels(spaceId){
 const id=String(spaceId||"");if(!id)return;
 socket.timeout(10000).emit("load-space-channels",{spaceId:id},(err,result)=>{
  if(err||!result?.ok)return setState(result?.error||"Channels could not be loaded.");
  selectedSpaceId=id;currentSpaceRole=result.space.role;$("spaceChannelList").replaceChildren();$("spaceChannelList").classList.remove("hidden");
  const canManage=["owner","admin"].includes(result.space.role);
  $("spaceChannelTools").classList.toggle("hidden",!canManage);
  $("spaceMemberTools").classList.toggle("hidden",!canManage);
  $("spaceMemberIds").value="";$("spaceMembersList").classList.add("hidden");
  result.channels.forEach(channel=>{
   const row=document.createElement("div");row.className="space-channel-row";
   const button=document.createElement("button");button.type="button";button.className="conversation-item";
   const copy=document.createElement("span");copy.className="conversation-copy";const name=document.createElement("b");name.textContent="# "+channel.name;copy.append(name);button.append(copy);button.onclick=()=>openSpaceChannel(result.space,channel);row.append(button);
   if(canManage&&channel.name!=="general"){
    const rename=document.createElement("button");rename.type="button";rename.className="space-manage-button";rename.textContent="Rename";
    rename.onclick=()=>{const next=prompt("New channel name:",channel.name);if(next===null)return;socket.timeout(8000).emit("rename-space-channel",{spaceId:id,channelId:channel.id,name:next},(e,r)=>{if(e||!r?.ok)return setState(r?.error||"Channel could not be renamed.");loadSpaceChannels(id);if(selectedChannelId===channel.id){selectedChannelName=r.channel.name;$("chatTitle").textContent=result.space.name+" · #"+r.channel.name;}});};
    const remove=document.createElement("button");remove.type="button";remove.className="space-manage-button";remove.textContent="Delete";
    remove.onclick=()=>{if(!confirm("Delete #"+channel.name+" and its messages? This cannot be undone."))return;socket.timeout(8000).emit("delete-space-channel",{spaceId:id,channelId:channel.id},(e,r)=>{if(e||!r?.ok)return setState(r?.error||"Channel could not be deleted.");if(selectedChannelId===channel.id){selectedChannelId=null;selectedChatType=null;clearChatMessages();$("chatTitle").textContent="Choose a conversation";}loadSpaceChannels(id);});};
    row.append(rename,remove);
   }
   $("spaceChannelList").append(row);
  });
  if(result.space.role!=="owner"){
   const leave=document.createElement("button");leave.type="button";leave.className="space-leave-button";leave.textContent="Leave space";
   leave.onclick=()=>{if(!confirm("Leave "+result.space.name+"? You will need an invite to rejoin."))return;socket.timeout(8000).emit("leave-space",{spaceId:id},(e,r)=>{if(e||!r?.ok)return setState(r?.error||"Could not leave space.");selectedSpaceId=null;selectedChannelId=null;selectedChatType=null;clearChatMessages();$("spaceChannelList").classList.add("hidden");$("spaceMemberTools").classList.add("hidden");$("spaceChannelTools").classList.add("hidden");loadSpaces();setState("You left the space.");});};
   $("spaceChannelList").append(leave);
  }
  $("spaceChannelName").value="";
 });
}
$("createSpaceChannel").onclick=()=>{
 if(!selectedSpaceId)return setState("Choose a space first.");
 const name=$("spaceChannelName").value.trim();
 if(name.length<2)return setState("Enter a channel name with at least 2 characters.");
 $("createSpaceChannel").disabled=true;
 socket.timeout(12000).emit("create-space-channel",{spaceId:selectedSpaceId,name},(err,result)=>{
  $("createSpaceChannel").disabled=false;
  if(err||!result?.ok)return setState(result?.error||"Channel could not be created.");
  $("spaceChannelName").value="";
  loadSpaceChannels(selectedSpaceId);
  setState("Channel #"+result.channel.name+" created.");
 });
};
function loadSpaceMembers(){
 if(!selectedSpaceId)return;
 socket.timeout(10000).emit("load-space-members",{spaceId:selectedSpaceId},(err,result)=>{
  if(err||!result?.ok)return setState(result?.error||"Members could not be loaded.");
  const root=$("spaceMembersList");root.replaceChildren();root.classList.remove("hidden");
  result.members.forEach(member=>{
   const row=document.createElement("div");row.className="space-member-row";
   const info=document.createElement("span");info.className="space-member-info";
   const name=document.createElement("b");name.textContent=member.name+" · "+member.role;
   const number=document.createElement("small");number.textContent=member.number;info.append(name,number);row.append(info);
   if(result.myRole==="owner"&&member.role!=="owner"){
    const role=document.createElement("button");role.type="button";role.className="secondary";role.textContent=member.role==="admin"?"Make member":"Make admin";
    role.onclick=()=>socket.timeout(8000).emit("set-space-member-role",{spaceId:selectedSpaceId,memberNumber:member.number,role:member.role==="admin"?"member":"admin"},(e,r)=>{if(e||!r?.ok)return setState(r?.error||"Role could not be updated.");loadSpaceMembers();});
    row.append(role);
   }
   if(["owner","admin"].includes(result.myRole)&&member.role!=="owner"&&(result.myRole==="owner"||member.role==="member")){
    const remove=document.createElement("button");remove.type="button";remove.className="secondary";remove.textContent="Remove";
    remove.onclick=()=>{if(!confirm("Remove "+member.name+" from this space?"))return;socket.timeout(8000).emit("remove-space-member",{spaceId:selectedSpaceId,memberNumber:member.number},(e,r)=>{if(e||!r?.ok)return setState(r?.error||"Member could not be removed.");loadSpaceMembers();loadSpaces();});};
    row.append(remove);
   }
   root.append(row);
  });
  if(!result.members.length){const empty=document.createElement("small");empty.textContent="No members yet.";root.append(empty);}
 });
}
$("inviteSpaceMembers").onclick=()=>{
 if(!selectedSpaceId)return setState("Choose a space first.");
 const members=$("spaceMemberIds").value.split(/[\s,;]+/).map(x=>x.trim()).filter(Boolean);
 if(!members.length)return setState("Enter one or more WorldCall IDs.");
 $("inviteSpaceMembers").disabled=true;
 socket.timeout(12000).emit("add-space-members",{spaceId:selectedSpaceId,members},(err,result)=>{
  $("inviteSpaceMembers").disabled=false;
  if(err||!result?.ok)return setState(result?.error||"Members could not be invited.");
  $("spaceMemberIds").value="";loadSpaceMembers();loadSpaces();setState(result.added+" new member(s) added.");
 });
};
$("showSpaceMembers").onclick=()=>loadSpaceMembers();
function openSpaceChannel(space,channel){
 prepareChatSwitch(channel.id);selectedChatType="space";selectedSpaceId=space.id;selectedChannelId=channel.id;selectedChannelName=channel.name;selectedChatId=null;selectedGroupId=null;
 $("chatTitle").textContent=space.name+" · #"+channel.name;$("groupMeta").textContent="Community channel";$("groupMeta").classList.remove("hidden");
 $("addGroupPeople").classList.add("hidden");$("voiceNote").classList.add("hidden");$("chatFootText").textContent="Messages are visible to members of this space.";
 $("chatInput").placeholder="Message #"+channel.name+"…";setReplyingToMessage(null);setEditingMessage(null);
 socket.timeout(10000).emit("load-space-history",{channelId:channel.id},(err,result)=>{
  if(err||!result?.ok)return setState(result?.error||"Channel history could not be loaded.");
  if(selectedChatType!=="space"||selectedChannelId!==channel.id)return;
  clearChatMessages();
  if(!result.messages.length){const empty=document.createElement("div");empty.className="chat-empty";const title=document.createElement("b");title.textContent="Welcome to #"+channel.name;const note=document.createElement("p");note.textContent="Start the conversation in this channel.";empty.append(title,note);$("chatMessages").append(empty);}
  result.messages.forEach(message=>appendSpaceChatMessage({...message,canModerate:["owner","admin"].includes(result.myRole)}));
 });
}
function appendSpaceChatMessage(msg){
 const root=$("chatMessages"),empty=root.querySelector(".chat-empty");if(empty)empty.remove();
 const bubble=document.createElement("div");bubble.className="chat-bubble"+(msg.from===me?.number?" mine":"");bubble.dataset.spaceMessageId=String(msg.id||"");
 const author=document.createElement("b");author.textContent=msg.from===me?.number?"You":(msg.name||"Space member");
 const body=document.createElement("div");body.className="message-body";body.textContent=msg.text||"";
 const time=document.createElement("time");time.textContent=new Date(msg.at||Date.now()).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});
 bubble.append(author,body,time);
 if(msg.canModerate){
  const remove=document.createElement("button");remove.type="button";remove.className="space-message-remove";remove.textContent="Remove";
  remove.onclick=()=>{if(!confirm("Remove this message for everyone in the space?"))return;socket.timeout(8000).emit("moderate-space-message",{channelId:selectedChannelId,messageId:msg.id},(e,r)=>{if(e||!r?.ok)return setState(r?.error||"Message could not be removed.");bubble.remove();});};
  bubble.append(remove);
 }
 root.append(bubble);root.scrollTop=root.scrollHeight;
}

socket.on("space-message-removed",data=>{
 if(selectedChatType==="space"&&data.channelId===selectedChannelId){const node=$("chatMessages").querySelector('[data-space-message-id="'+CSS.escape(String(data.messageId))+'"]');node?.remove();}
});
socket.on("space-room-chat",msg=>{
 if(msg.from!==me?.number)notifyWorldCallMessage("space-"+msg.channelId);
 if(selectedChatType==="space"&&msg.channelId===selectedChannelId){appendSpaceChatMessage({...msg,canModerate:["owner","admin"].includes(currentSpaceRole)});playUISound("message");}
});
function loadGroups(){
 if(!me)return;
 socket.timeout(10000).emit("load-groups",{},(err,result)=>{
  if(err||!result?.ok){setState(result?.error||"Could not load group chats.");return;}
  renderGroups(result.groups||[]);
 });
}
$("newGroup").onclick=()=>{
 $("groupCreatePanel").classList.toggle("hidden");$("groupAddPanel").classList.add("hidden");
 if(!$("groupCreatePanel").classList.contains("hidden"))$("groupNameInput").focus();
};
$("cancelCreateGroup").onclick=()=>{$("groupCreatePanel").classList.add("hidden");$("groupNameInput").value="";$("groupMemberIdsInput").value="";};
$("createGroupConfirm").onclick=()=>{
 const name=$("groupNameInput").value.trim();
 const members=$("groupMemberIdsInput").value.split(/[\s,;]+/).map(x=>x.trim()).filter(Boolean);
 if(name.length<2)return setState("Give your group a name with at least 2 characters.");
 if(!members.length)return setState("Add at least one other WorldCall ID.");
 if(members.length>49)return setState("A group can have up to 50 members including you.");
 $("createGroupConfirm").disabled=true;
 socket.timeout(15000).emit("create-group",{name,members},(err,result)=>{
  $("createGroupConfirm").disabled=false;
  if(err||!result?.ok){setState(result?.error||"Could not create the group.");return;}
  $("groupCreatePanel").classList.add("hidden");$("groupNameInput").value="";$("groupMemberIdsInput").value="";
  loadGroups();openGroupChat(result.group.id,result.group.name,result.group.memberCount);
  setState("Group created. Invite your people to start chatting.");
 });
};
$("addGroupPeople").onclick=()=>{
 if(selectedChatType!=="group"||!selectedGroupId)return;
 $("groupAddPanel").classList.toggle("hidden");$("groupCreatePanel").classList.add("hidden");
 if(!$("groupAddPanel").classList.contains("hidden"))$("groupAddIdsInput").focus();
};
$("cancelAddGroupPeople").onclick=()=>{$("groupAddPanel").classList.add("hidden");$("groupAddIdsInput").value="";};
$("confirmAddGroupPeople").onclick=()=>{
 if(selectedChatType!=="group"||!selectedGroupId)return setState("Open a group first.");
 const members=$("groupAddIdsInput").value.split(/[\s,;]+/).map(x=>x.trim()).filter(Boolean);
 if(!members.length)return setState("Enter at least one 8-digit WorldCall ID.");
 $("confirmAddGroupPeople").disabled=true;
 socket.timeout(15000).emit("add-group-members",{groupId:selectedGroupId,members},(err,result)=>{
  $("confirmAddGroupPeople").disabled=false;
  if(err||!result?.ok){setState(result?.error||"Could not add people to the group.");return;}
  $("groupAddIdsInput").value="";$("groupAddPanel").classList.add("hidden");
  loadGroups();loadGroupHistory(selectedGroupId);setState(result.addedCount+" member(s) added to the group.");
 });
};
function openGroupChat(groupId,name,memberCount){
 const id=String(groupId||"");if(!/^[1-9]\d{0,17}$/.test(id))return;
 prepareChatSwitch(id);
 selectedChatType="group";selectedGroupId=id;selectedChatId=null;selectedGroupName=name||"Group chat";
 $("chatTitle").textContent=selectedGroupName;updateRenameFriendButton();$("groupMeta").textContent=(Number(memberCount)||1)+" members";$("groupMeta").classList.remove("hidden");
 $("addGroupPeople").classList.remove("hidden");$("voiceNote").classList.add("hidden");
 $("chatFootText").textContent="Group messages are shared with every member.";
 $("groupAddPanel").classList.add("hidden");$("chatInput").placeholder="Message the group…";
 document.querySelectorAll("#conversationList .conversation-item").forEach(item=>item.classList.remove("active"));
 document.querySelectorAll("#groupList .conversation-item").forEach(item=>item.classList.toggle("active",item.dataset.groupId===id));
 loadGroupHistory(id);
}
function loadGroupHistory(groupId){
 const id=String(groupId||"");if(!id||!me)return;
 clearTimeout(typingStopTimer);typingStopTimer=null;clearTimeout(remoteTypingTimer);$("typingIndicator").classList.add("hidden");
 setReplyingToMessage(null);setEditingMessage(null);selectedChatType="group";selectedGroupId=id;selectedChatId=null;
 socket.timeout(10000).emit("load-group-history",{groupId:id},(err,result)=>{
  if(err||!result?.ok){setState(result?.error||"Could not load this group.");return;}
  if(selectedChatType!=="group"||selectedGroupId!==id)return;
  selectedGroupName=result.group.name;$("chatTitle").textContent=result.group.name;
  $("groupMeta").textContent=result.group.members.length+" members";$("groupMeta").classList.remove("hidden");
  $("addGroupPeople").classList.toggle("hidden",result.group.role!=="admin");
  $("chatFootText").textContent=result.group.members.map(m=>m.name+(m.role==="admin"?" · admin":"")).join("  ·  ");
  clearChatMessages();
  if(!result.messages?.length){
   const empty=document.createElement("div");empty.className="chat-empty";
   const mark=document.createElement("div");mark.textContent="✦";
   const title=document.createElement("b");title.textContent="Welcome to "+result.group.name;
   const note=document.createElement("p");note.textContent="Your group is ready. Send the first message.";
   empty.append(mark,title,note);$("chatMessages").append(empty);return;
  }
  result.messages.forEach(appendGroupChatMessage);
 });
}
function renderGroupMessageReactions(bubble,messageId,reactions){
 let bar=bubble.querySelector(".message-reactions");
 if(!bar){bar=document.createElement("div");bar.className="message-reactions";bubble.append(bar);}
 bar.replaceChildren();
 (Array.isArray(reactions)?reactions:[]).forEach(item=>{
  if(!["👏","❤️","😂","👍","🎉","✨"].includes(item.emoji)||!Number.isFinite(Number(item.count))||Number(item.count)<1)return;
  const chip=document.createElement("button");chip.type="button";
  chip.className="message-reaction-chip"+(item.reactedByMe?" active":"");
  chip.textContent=item.emoji+" "+item.count;
  chip.setAttribute("aria-label",item.emoji+" reaction, "+item.count+" total");
  chip.onclick=()=>sendGroupMessageReaction(messageId,item.emoji);bar.append(chip);
 });
 if(!bar.childElementCount)bar.remove();
}
function sendGroupMessageReaction(messageId,reaction){
 const groupId=selectedGroupId;if(!groupId)return;
 socket.timeout(8000).emit("group-message-reaction",{groupId,messageId,reaction},(err,result)=>{
  if(err||!result?.ok){setState(result?.error||"Group reaction could not be saved.");return;}
  updateGroupMessageReactions(messageId,result.reactions||[]);
 });
}
function updateGroupMessageReactions(messageId,reactions){
 const id=String(messageId||"");
 if(!/^[1-9]\d{0,17}$/.test(id))return;
 const bubble=$("chatMessages").querySelector('[data-group-message-id="'+id+'"]');
 if(bubble)renderGroupMessageReactions(bubble,id,reactions);
}
function updateGroupReadReceipts(reads){
 (Array.isArray(reads)?reads:[]).forEach(item=>{
  const id=String(item.messageId||""),count=Number(item.count)||0;
  if(!/^[1-9]\d{0,17}$/.test(id))return;
  const bubble=$("chatMessages").querySelector('[data-group-message-id="'+id+'"]');
  if(!bubble)return;
  const status=bubble.querySelector(".message-read-status");
  if(!status)return;
  status.textContent=count>0?"Seen by "+count:"Sent";
  status.classList.toggle("is-read",count>0);
 });
}
function applyGroupMessageUpdate(update){
 const id=String(update?.id||"");
 if(!/^[1-9]\d{0,17}$/.test(id))return;
 const bubble=$("chatMessages").querySelector('[data-group-message-id="'+id+'"]');if(!bubble)return;
 const body=bubble.querySelector(".message-body");if(body)body.textContent=String(update.text||"");
 document.querySelectorAll('[data-reply-to-id="'+id+'"] span').forEach(node=>node.textContent=String(update.text||"").slice(0,180));
 let edited=bubble.querySelector(".message-edited");
 if(!edited){edited=document.createElement("small");edited.className="message-edited";bubble.append(edited);}
 edited.textContent="edited";
}
function applyGroupMessageDeletion(update){
 const id=String(update?.id||"");
 if(!/^[1-9]\d{0,17}$/.test(id))return;
 const bubble=$("chatMessages").querySelector('[data-group-message-id="'+id+'"]');if(!bubble)return;
 const body=bubble.querySelector(".message-body");if(body)body.textContent="This message was deleted.";
 bubble.classList.add("message-deleted");
 document.querySelectorAll('[data-reply-to-id="'+id+'"] span').forEach(node=>node.textContent="This message was deleted.");
 bubble.querySelector(".message-actions")?.remove();bubble.querySelector(".message-reaction-picker")?.remove();
 bubble.querySelector(".message-reactions")?.remove();bubble.querySelector(".message-edited")?.remove();
}
function appendGroupChatMessage(msg){
 const root=$("chatMessages"),empty=root.querySelector(".chat-empty");if(empty)empty.remove();
 const bubble=document.createElement("div");bubble.className="chat-bubble group-chat-bubble"+(msg.from===me?.number?" mine":"");
 if(msg.id)bubble.dataset.groupMessageId=String(msg.id);
 const author=document.createElement("b");author.textContent=msg.from===me?.number?"You":(msg.name||"Group member");
 bubble.append(author);
 if(msg.replyTo){
  const quote=document.createElement("div");quote.className="message-reply-quote";quote.dataset.replyToId=String(msg.replyTo.id||"");
  const quoteLabel=document.createElement("b");quoteLabel.textContent="↪ "+(msg.replyTo.from===me?.number?"You":friendDisplayName(msg.replyTo.from,msg.replyTo.name||"Reply"));
  const quoteText=document.createElement("span");quoteText.textContent=String(msg.replyTo.text||"").slice(0,180);
  quote.append(quoteLabel,quoteText);bubble.append(quote);
 }
 const body=document.createElement("div");body.className="message-body";body.textContent=msg.deleted?"This message was deleted.":(msg.text||"");
 const time=document.createElement("time");time.textContent=new Date(msg.at||Date.now()).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});
 bubble.append(body,time);
 if(msg.from===me?.number){
  const readStatus=document.createElement("small");readStatus.className="message-read-status";
  const readCount=Number(msg.readCount)||0;readStatus.textContent=readCount>0?"Seen by "+readCount:"Sent";
  readStatus.classList.toggle("is-read",readCount>0);bubble.append(readStatus);
 }
 if(msg.editedAt&&!msg.deleted){const edited=document.createElement("small");edited.className="message-edited";edited.textContent="edited";bubble.append(edited);}
 if(msg.id&&!msg.deleted){
  const actions=document.createElement("div");actions.className="message-actions";
  const replyButton=document.createElement("button");replyButton.type="button";replyButton.className="message-action-btn";replyButton.textContent="Reply";
  replyButton.onclick=()=>setReplyingToMessage(msg);
  const reactButton=document.createElement("button");reactButton.type="button";reactButton.className="message-action-btn";reactButton.textContent="React";
  const picker=document.createElement("div");picker.className="message-reaction-picker hidden";
  ["👏","❤️","😂","👍","🎉","✨"].forEach(emoji=>{
   const choice=document.createElement("button");choice.type="button";choice.textContent=emoji;choice.setAttribute("aria-label","React with "+emoji);
   choice.onclick=()=>{sendGroupMessageReaction(msg.id,emoji);picker.classList.add("hidden");};
   picker.append(choice);
  });
  reactButton.onclick=()=>picker.classList.toggle("hidden");actions.append(replyButton,reactButton);
  if(msg.from===me?.number){
   const editButton=document.createElement("button");editButton.type="button";editButton.className="message-action-btn";editButton.textContent="Edit";
   editButton.onclick=()=>setEditingMessage({...msg,text:bubble.querySelector(".message-body")?.textContent||""});
   const deleteButton=document.createElement("button");deleteButton.type="button";deleteButton.className="message-action-btn destructive";deleteButton.textContent="Delete";
   deleteButton.onclick=()=>deleteGroupMessage(msg.id);actions.append(editButton,deleteButton);
  }
  bubble.append(actions,picker);renderGroupMessageReactions(bubble,msg.id,msg.reactions||[]);
 }
 if(msg.deleted)bubble.classList.add("message-deleted");
 root.append(bubble);root.scrollTop=root.scrollHeight;
}
function deleteGroupMessage(messageId){
 if(!selectedGroupId||!window.confirm("Delete this message for everyone in this group?"))return;
 const groupId=selectedGroupId;
 socket.timeout(10000).emit("delete-group-message",{groupId,messageId},(err,result)=>{
  if(err||!result?.ok){setState(result?.error||"Group message could not be deleted.");return;}
  applyGroupMessageDeletion(result.update);loadGroups();
 });
}
function sendGroupChatText(text){
 const groupId=selectedGroupId;if(!groupId)return setState("Choose a group before sending a message.");
 if(editingMessageId){
  socket.timeout(10000).emit("edit-group-message",{groupId,messageId:editingMessageId,text},(err,result)=>{
   if(err||!result?.ok){setState(result?.error||"Group message could not be edited.");return;}
   applyGroupMessageUpdate(result.update);setEditingMessage(null);$("chatInput").value="";loadGroups();
  });
  return;
 }
 const replyToId=replyingToMessage?.id||null;
 socket.timeout(10000).emit("group-chat",{groupId,text,replyToId},(err,result)=>{
  if(err||!result?.ok){setState(result?.error||"The group message could not be saved.");return;}
  if(selectedChatType==="group"&&selectedGroupId===groupId)appendGroupChatMessage(result.message);
  $("chatInput").value="";setReplyingToMessage(null);loadGroups();playUISound("message");
 });
}
socket.on("group-room-chat",msg=>{
 if(msg.from!==me?.number)notifyWorldCallMessage("group-"+msg.groupId);
 if(selectedChatType==="group"&&msg.groupId===selectedGroupId){
  appendGroupChatMessage(msg);playUISound("message");
  socket.timeout(8000).emit("mark-group-read",{groupId:selectedGroupId},()=>{});
 }
 loadGroups();
});
socket.on("group-messages-read",data=>{
 if(selectedChatType==="group"&&data?.groupId===selectedGroupId)updateGroupReadReceipts(data.reads||[]);
});
socket.on("group-message-reaction-update",data=>{
 if(selectedChatType==="group"&&data?.groupId===selectedGroupId)updateGroupMessageReactions(data.messageId,data.reactions||[]);
});
socket.on("group-message-updated",update=>{
 if(selectedChatType==="group"&&update?.groupId===selectedGroupId)applyGroupMessageUpdate(update);
 loadGroups();
});
socket.on("group-message-deleted",update=>{
 if(selectedChatType==="group"&&update?.groupId===selectedGroupId)applyGroupMessageDeletion(update);
 loadGroups();
});
socket.on("group-added",()=>loadGroups());
socket.on("group-members-updated",data=>{
 if(selectedChatType==="group"&&data?.groupId===selectedGroupId)$("groupMeta").textContent=String(data.memberCount)+" members";
 loadGroups();
});
function openDirectChat(number,name){
 const nextId=String(number||"").trim();
 if(!/^\d{8}$/.test(nextId)||nextId===me?.number)return;
 prepareChatSwitch(nextId);selectedChatType="direct";selectedGroupId=null;
 $("groupMeta").classList.add("hidden");$("addGroupPeople").classList.add("hidden");$("voiceNote").classList.remove("hidden");
 $("chatFootText").textContent="Your latest 50 messages with this person are saved to your account.";
 $("chatInput").placeholder="Write a message…";selectedChatId=nextId;
 $("chatTitle").textContent=friendDisplayName(selectedChatId,name||selectedChatId);updateRenameFriendButton();
 loadChatHistory(selectedChatId);
 renderConversationsWindowSelection();
}
function renderConversationsWindowSelection(){
 document.querySelectorAll(".conversation-item").forEach(item=>item.classList.toggle("active",item.dataset.number===selectedChatId));
}
function clearChatMessages(){
 const root=$("chatMessages");root.replaceChildren();
}
function loadChatHistory(other){
 if(!other||!me)return;
 selectedChatType="direct";selectedGroupId=null;
 $("groupMeta").classList.add("hidden");$("addGroupPeople").classList.add("hidden");$("voiceNote").classList.remove("hidden");
 $("chatFootText").textContent="Your latest 50 messages with this person are saved to your account.";
 $("chatInput").placeholder="Write a message…";
 clearTimeout(typingStopTimer);typingStopTimer=null;clearTimeout(remoteTypingTimer);$("typingIndicator").classList.add("hidden");
 setReplyingToMessage(null);setEditingMessage(null);
 selectedChatId=other;
 socket.timeout(10000).emit("load-room-history",{with:other},(err,result)=>{
  if(err||!result?.ok){setState(result?.error||"Could not load saved messages.");return;}
  if(selectedChatId!==other)return;
  clearChatMessages();
  if(!result.messages?.length){
   const empty=document.createElement("div");empty.className="chat-empty";
   const mark=document.createElement("div");mark.textContent="✧";
   const title=document.createElement("b");title.textContent="Say hello.";
   const note=document.createElement("p");note.textContent="Your messages with this person will be saved here.";
   empty.append(mark,title,note);$("chatMessages").append(empty);return;
  }
  result.messages.forEach(appendChatMessage);
 });

}
function setEditingMessage(msg){
 editingMessageId=msg?String(msg.id):null;
 const panel=$("editComposer");
 if(!editingMessageId){panel.classList.add("hidden");$("editComposerText").textContent="";$("sendChat").textContent="↑";return;}
 setReplyingToMessage(null);
 $("editComposerText").textContent="Edit your message";
 panel.classList.remove("hidden");$("sendChat").textContent="✓";
 $("chatInput").value=String(msg.text||"");$("chatInput").focus();
}
$("cancelEdit").onclick=()=>setEditingMessage(null);
function editSavedMessage(id,text){
 socket.timeout(10000).emit("edit-message",{messageId:id,text},(err,result)=>{
  if(err||!result?.ok){setState(result?.error||"Message could not be edited.");return;}
  applyMessageUpdate(result.update);setEditingMessage(null);$("chatInput").value="";loadConversations();
 });
}
function deleteSavedMessage(id){
 if(!window.confirm("Delete this message for everyone in this chat?"))return;
 socket.timeout(10000).emit("delete-message",{messageId:id},(err,result)=>{
  if(err||!result?.ok){setState(result?.error||"Message could not be deleted.");return;}
  applyMessageDeletion(result.update);loadConversations();
 });
}
function applyMessageUpdate(update){
 const id=String(update?.id||"");
 if(!/^[1-9]\d{0,17}$/.test(id))return;
 const bubble=$("chatMessages").querySelector('[data-message-id="'+id+'"]');if(!bubble)return;
 const body=bubble.querySelector(".message-body");if(body)body.textContent=String(update.text||"");
 document.querySelectorAll('[data-reply-to-id="'+id+'"] span').forEach(node=>node.textContent=String(update.text||"").slice(0,180));
 let edited=bubble.querySelector(".message-edited");
 if(!edited){edited=document.createElement("small");edited.className="message-edited";bubble.append(edited);}
 edited.textContent="edited";
}
function applyMessageDeletion(update){
 const id=String(update?.id||"");
 if(!/^[1-9]\d{0,17}$/.test(id))return;
 const bubble=$("chatMessages").querySelector('[data-message-id="'+id+'"]');if(!bubble)return;
 const body=bubble.querySelector(".message-body");if(body)body.textContent="This message was deleted.";
 bubble.classList.add("message-deleted");
 document.querySelectorAll('[data-reply-to-id="'+id+'"] span').forEach(node=>node.textContent="This message was deleted.");
 bubble.querySelector(".message-actions")?.remove();
 bubble.querySelector(".message-reaction-picker")?.remove();
 bubble.querySelector(".message-reactions")?.remove();
 bubble.querySelector(".message-edited")?.remove();
}
function setReplyingToMessage(msg){
 if(msg&&editingMessageId)setEditingMessage(null);
 replyingToMessage=msg?{id:String(msg.id),from:msg.from,name:msg.name||"WorldCall user",text:String(msg.text||"").slice(0,240)}:null;
 const panel=$("replyComposer");
 if(!replyingToMessage){panel.classList.add("hidden");$("replyComposerText").textContent="";return;}
 $("replyComposerText").textContent=(replyingToMessage.from===me?.number?"You":replyingToMessage.name)+": "+replyingToMessage.text;
 panel.classList.remove("hidden");$("chatInput").focus();
}
$("cancelReply").onclick=()=>setReplyingToMessage(null);
function renderMessageReactions(bubble,messageId,reactions){
 let bar=bubble.querySelector(".message-reactions");
 if(!bar){bar=document.createElement("div");bar.className="message-reactions";bubble.append(bar);}
 bar.replaceChildren();
 (Array.isArray(reactions)?reactions:[]).forEach(item=>{
  if(!["👏","❤️","😂","👍","🎉","✨"].includes(item.emoji)||!Number.isFinite(Number(item.count))||Number(item.count)<1)return;
  const chip=document.createElement("button");chip.type="button";
  chip.className="message-reaction-chip"+(item.reactedByMe?" active":"");
  chip.textContent=item.emoji+" "+item.count;
  chip.setAttribute("aria-label",item.emoji+" reaction, "+item.count+" total");
  chip.onclick=()=>sendMessageReaction(messageId,item.emoji);bar.append(chip);
 });
 if(!bar.childElementCount)bar.remove();
}
function sendMessageReaction(messageId,reaction){
 socket.timeout(8000).emit("message-reaction",{messageId,reaction},(err,result)=>{
  if(err||!result?.ok){setState(result?.error||"Reaction could not be saved.");return;}
  updateMessageReactions(messageId,result.reactions||[]);
 });
}
function updateMessageReactions(messageId,reactions){
 const id=String(messageId||"");
 if(!/^[1-9]\d{0,17}$/.test(id))return;
 const bubble=$("chatMessages").querySelector('[data-message-id="'+id+'"]');
 if(bubble)renderMessageReactions(bubble,id,reactions);
}
function appendChatMessage(msg){
 const root=$("chatMessages");const empty=root.querySelector(".chat-empty");if(empty)empty.remove();
 const bubble=document.createElement("div");bubble.className="chat-bubble"+(msg.from===me?.number?" mine":"");
 const author=document.createElement("b");author.textContent=msg.from===me?.number?"You":friendDisplayName(msg.from,msg.name||"Guest");
 bubble.append(author);
 if(msg.id)bubble.dataset.messageId=String(msg.id);
 if(msg.replyTo){
  const quote=document.createElement("div");quote.className="message-reply-quote";quote.dataset.replyToId=String(msg.replyTo.id||"");
  const quoteLabel=document.createElement("b");quoteLabel.textContent="↪ "+(msg.replyTo.from===me?.number?"You":(msg.replyTo.name||"Reply"));
  const quoteText=document.createElement("span");quoteText.textContent=String(msg.replyTo.text||"").slice(0,180);
  quote.append(quoteLabel,quoteText);bubble.append(quote);
 }
 const body=document.createElement("div");body.className="message-body";
 if(msg.audio){
  const blob=msg.audio instanceof Blob?msg.audio:new Blob([msg.audio],{type:msg.type||"audio/webm"});
  const player=document.createElement("audio");player.controls=true;player.preload="metadata";player.src=URL.createObjectURL(blob);player.className="voice-note-player";body.append(player);
  const note=document.createElement("small");note.textContent="Voice note · "+Math.round(msg.duration||0)+" sec";body.append(note);
 }else body.textContent=msg.deleted?"This message was deleted.":(msg.text||"");
 bubble.append(body);
 const time=document.createElement("time");time.textContent=new Date(msg.at||Date.now()).toLocaleTimeString([],{hour:"2-digit",minute:"2-digit"});
 bubble.append(time);
 if(msg.id&&msg.from===me?.number){
  const readStatus=document.createElement("small");readStatus.className="message-read-status";
  const messageId=String(msg.id),pendingSeen=pendingReadMessageIds.has(messageId);
  pendingReadMessageIds.delete(messageId);
  readStatus.dataset.readStatus=messageId;readStatus.textContent=(msg.readAt||pendingSeen)?"Seen":"Sent";
  readStatus.classList.toggle("is-read",Boolean(msg.readAt||pendingSeen));bubble.append(readStatus);
 }
 if(msg.editedAt&&!msg.deleted){const edited=document.createElement("small");edited.className="message-edited";edited.textContent="edited";bubble.append(edited);}
 if(msg.id&&!msg.audio&&!msg.deleted){
  const actions=document.createElement("div");actions.className="message-actions";
  const replyButton=document.createElement("button");replyButton.type="button";replyButton.className="message-action-btn";replyButton.textContent="Reply";
  replyButton.onclick=()=>setReplyingToMessage(msg);
  const reactButton=document.createElement("button");reactButton.type="button";reactButton.className="message-action-btn";reactButton.textContent="React";
  const picker=document.createElement("div");picker.className="message-reaction-picker hidden";
  ["👏","❤️","😂","👍","🎉","✨"].forEach(emoji=>{
   const choice=document.createElement("button");choice.type="button";choice.textContent=emoji;choice.setAttribute("aria-label","React with "+emoji);
   choice.onclick=()=>{sendMessageReaction(msg.id,emoji);picker.classList.add("hidden");};
   picker.append(choice);
  });
  reactButton.onclick=()=>picker.classList.toggle("hidden");
  actions.append(replyButton,reactButton);
  if(msg.from===me?.number){
   const editButton=document.createElement("button");editButton.type="button";editButton.className="message-action-btn";editButton.textContent="Edit";
   editButton.onclick=()=>setEditingMessage({...msg,text:bubble.querySelector(".message-body")?.textContent||""});
   const deleteButton=document.createElement("button");deleteButton.type="button";deleteButton.className="message-action-btn destructive";deleteButton.textContent="Delete";
   deleteButton.onclick=()=>deleteSavedMessage(msg.id);
   actions.append(editButton,deleteButton);
  }
  bubble.append(actions,picker);
  renderMessageReactions(bubble,msg.id,msg.reactions||[]);
 }
 if(msg.deleted)bubble.classList.add("message-deleted");
 root.append(bubble);root.scrollTop=root.scrollHeight;
}
let voiceRecorder=null,voiceChunks=[],voiceStart=0,voiceTimer=null;
$("voiceNote").onclick=async()=>{
 if(!selectedChatId||!peer||!pc||pc.connectionState!=="connected")return setState("Voice notes are available during a connected call.");
 if(voiceRecorder?.state==="recording"){voiceRecorder.stop();return;}
 if(!window.MediaRecorder)return setState("Voice notes are not supported in this browser.");
 let stream;
 try{
  stream=await getMic();
  const type=["audio/webm;codecs=opus","audio/webm","audio/mp4"].find(t=>MediaRecorder.isTypeSupported(t));
  voiceChunks=[];voiceRecorder=new MediaRecorder(stream,type?{mimeType:type}:undefined);voiceStart=Date.now();
  voiceRecorder.ondataavailable=e=>{if(e.data?.size)voiceChunks.push(e.data);};
  voiceRecorder.onstop=()=>{
   clearTimeout(voiceTimer);stream.getTracks().forEach(t=>t.stop());
   const blob=new Blob(voiceChunks,{type:voiceRecorder.mimeType||"audio/webm"});
   const duration=Math.max(1,Math.min(30,Math.round((Date.now()-voiceStart)/1000)));
   $("voiceNote").textContent="🎙 Voice note";
   if(blob.size>2*1024*1024)return setState("Voice note too large. Record a shorter one.");
   if(!blob.size)return;
   appendChatMessage({from:me.number,name:me.name,audio:blob,type:blob.type,duration,at:Date.now()});
   socket.emit("voice-note",{to:peer,audio:blob,type:blob.type,duration});
  };
  voiceRecorder.start();$("voiceNote").textContent="■ Stop recording";setState("Recording voice note · maximum 30 seconds.");
  voiceTimer=setTimeout(()=>{if(voiceRecorder?.state==="recording")voiceRecorder.stop();},30000);
 }catch(e){stream?.getTracks().forEach(t=>t.stop());setState("Microphone permission is required for voice notes.");}
};
socket.on("voice-note",msg=>{if(msg.from===peer){appendChatMessage(msg);playUISound("message");}});
function sendTypingState(to,typing){
 if(!to||!socket.connected)return;
 if(selectedChatType==="group")socket.volatile.emit("group-typing",{groupId:to,typing:typing===true});
 else socket.volatile.emit("chat-typing",{to,typing:typing===true});
}
function stopChatTyping(){
 clearTimeout(typingStopTimer);typingStopTimer=null;
 const target=selectedChatType==="group"?selectedGroupId:selectedChatId;
 if(target)sendTypingState(target,false);
 lastTypingSentAt=0;
}
function prepareChatSwitch(nextId){
 stopChatTyping();
 clearTimeout(remoteTypingTimer);remoteTypingTimer=null;
 $("typingIndicator").classList.add("hidden");
}
function startChatTyping(){
 const target=selectedChatType==="group"?selectedGroupId:selectedChatId;
 if(!target)return;
 const now=Date.now();
 if(now-lastTypingSentAt>750){
  sendTypingState(target,true);lastTypingSentAt=now;
 }
 clearTimeout(typingStopTimer);
 typingStopTimer=setTimeout(()=>stopChatTyping(),1500);
}
function applyMessagesRead(data){
 if(!data||data.with!==selectedChatId||!Array.isArray(data.messageIds))return;
 data.messageIds.forEach(value=>{
  const id=String(value);
  if(!/^[0-9]{1,18}$/.test(id))return;
  const status=$("chatMessages").querySelector('[data-read-status="'+id+'"]');
  if(status){status.textContent="Seen";status.classList.add("is-read");}
  else{
   pendingReadMessageIds.add(id);
   if(pendingReadMessageIds.size>500)pendingReadMessageIds.delete(pendingReadMessageIds.values().next().value);
  }
 });
}
$("chatInput").addEventListener("input",()=>{
 if($("chatInput").value.trim())startChatTyping();else stopChatTyping();
});
$("chatInput").addEventListener("blur",stopChatTyping);
socket.on("chat-typing",data=>{
 if(selectedChatType!=="direct"||!data||data.from!==selectedChatId)return;
 clearTimeout(remoteTypingTimer);const indicator=$("typingIndicator");indicator.textContent="Typing…";
 indicator.classList.toggle("hidden",data.typing!==true);
 if(data.typing===true)remoteTypingTimer=setTimeout(()=>indicator.classList.add("hidden"),2600);
});
socket.on("group-typing",data=>{
 if(selectedChatType!=="group"||!data||data.groupId!==selectedGroupId)return;
 clearTimeout(remoteTypingTimer);const indicator=$("typingIndicator");
 indicator.textContent=(data.name||"A member")+" is typing…";indicator.classList.toggle("hidden",data.typing!==true);
 if(data.typing===true)remoteTypingTimer=setTimeout(()=>indicator.classList.add("hidden"),2600);
});
socket.on("messages-read",applyMessagesRead);
function sendChat(){
 stopChatTyping();
 const text=$("chatInput").value.trim();if(!text)return;
 if(selectedChatType==="group")return sendGroupChatText(text);
 if(selectedChatType==="space"){
  if(!selectedChannelId)return setState("Choose a channel before sending a message.");
  const channelId=selectedChannelId;
  socket.timeout(10000).emit("space-chat",{channelId,text},(err,result)=>{
   if(err||!result?.ok){setState(result?.error||"Channel message could not be saved.");return;}
   if(selectedChatType==="space"&&selectedChannelId===channelId)appendSpaceChatMessage(result.message);
   $("chatInput").value="";playUISound("message");
  });
  return;
 }
 const recipient=selectedChatId;
 if(!recipient)return setState("Choose a person from Messages before sending a chat.");
 if(text.length>1000)return setState("Please keep messages under 1,000 characters.");
 if(editingMessageId)return editSavedMessage(editingMessageId,text);
 const replyToId=replyingToMessage?.id||null;
 socket.timeout(10000).emit("room-chat",{to:recipient,text,replyToId},(err,result)=>{
  if(err||!result?.ok){setState(result?.error||"Message could not be saved. Try again.");return;}
  appendChatMessage(result.message);$("chatInput").value="";setReplyingToMessage(null);loadConversations();playUISound("message");
 });
}
$("sendChat").onclick=sendChat;
$("chatInput").addEventListener("keydown",e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();sendChat();}});
socket.on("room-chat",msg=>{
 if(msg.from!==me?.number)notifyWorldCallMessage("direct-"+msg.from);
 if(msg.from===selectedChatId){
  appendChatMessage(msg);playUISound("message");
  socket.emit("mark-chat-read",{with:msg.from});
 }
 loadConversations();
});
socket.on("message-reaction-update",data=>{
 if(data?.messageId&&data.reactions&&selectedChatId)updateMessageReactions(data.messageId,data.reactions);
});
socket.on("message-updated",update=>{applyMessageUpdate(update);loadConversations();});
socket.on("message-deleted",update=>{applyMessageDeletion(update);loadConversations();});
$("react").onclick=()=>{$("reactionTray").classList.toggle("hidden");};
document.querySelectorAll("[data-reaction]").forEach(btn=>btn.onclick=()=>{
 if(!peer)return setState("Join a call before reacting.");
 const reaction=btn.dataset.reaction;socket.emit("room-reaction",{to:peer,reaction});
 $("reactionFeed").textContent="You reacted "+reaction;$("reactionTray").classList.add("hidden");
});
socket.on("room-reaction",data=>{$("reactionFeed").textContent=(data.name||"Someone")+" reacted "+data.reaction;});



/* Meeting extras: hand raise, quick polls, and a synchronized focus timer. */
let handRaised=false,sharedTimerInterval=null,sharedTimerEnd=0;
function setHandState(raised,who){
 if(who==="me"){handRaised=raised;$("raiseHand").classList.toggle("active",raised);$("raiseHand").querySelector("small").textContent=raised?"Lower hand":"Raise hand";}
 $("liveTools").classList.remove("hidden");
 $("handStatus").textContent=raised?(who==="me"?"Your hand is raised":"The other participant raised a hand"):"No raised hands";
}
$("raiseHand").onclick=()=>{
 if(!peer)return;
 setHandState(!handRaised,"me");
 socket.emit("meeting-hand",{to:peer,raised:handRaised});
};
socket.on("meeting-hand",({from,raised})=>{
 if(from!==peer)return;
 setHandState(!!raised,"peer");
});
let activePoll=null;
$("createPoll").onclick=()=>{
 if(!peer)return;
 const question=prompt("What should the poll ask?");if(!question?.trim())return;
 const raw=prompt("Enter 2–4 options separated by commas (example: Yes, No, Maybe)");if(!raw)return;
 const options=raw.split(",").map(x=>x.trim()).filter(Boolean).slice(0,4);
 if(options.length<2)return setState("A poll needs at least two options.");
 activePoll={id:Date.now().toString(36)+Math.random().toString(36).slice(2,6),question:question.trim().slice(0,120),options:options.map(x=>x.slice(0,50)),votes:{}};
 showPoll(activePoll);
 socket.emit("meeting-poll",{to:peer,poll:{id:activePoll.id,question:activePoll.question,options:activePoll.options}});
};
function showPoll(poll){
 activePoll={...poll,votes:activePoll?.id===poll.id?activePoll.votes:{}};
 $("liveTools").classList.remove("hidden");$("pollCard").classList.remove("hidden");
 $("pollQuestion").textContent=poll.question;$("pollOptions").replaceChildren();
 poll.options.forEach((option,index)=>{
  const b=document.createElement("button");b.className="poll-option";b.textContent=option;
  b.onclick=()=>{if(!peer||!activePoll)return;socket.emit("meeting-poll-vote",{to:peer,pollId:poll.id,index});recordVote(index,"me");};
  $("pollOptions").append(b);
 });
 renderPollResults();
}
function recordVote(index,who){
 if(!activePoll||index<0||index>=activePoll.options.length)return;
 activePoll.votes[who]=index;renderPollResults();
}
function renderPollResults(){
 if(!activePoll)return;
 const counts=activePoll.options.map((_,i)=>Object.values(activePoll.votes).filter(v=>v===i).length);
 $("pollResults").textContent="Votes: "+counts.join(" · ")+"  (option order)";
}
socket.on("meeting-poll",({from,poll})=>{
 if(from!==peer||!poll||!Array.isArray(poll.options)||poll.options.length<2||poll.options.length>4)return;
 showPoll({id:String(poll.id),question:String(poll.question).slice(0,120),options:poll.options.map(x=>String(x).slice(0,50))});
});
socket.on("meeting-poll-vote",({from,pollId,index})=>{
 if(from!==peer||!activePoll||activePoll.id!==pollId||!Number.isInteger(index))return;
 recordVote(index,"peer");
});
function stopSharedTimer(notify=true){
 if(sharedTimerInterval)clearInterval(sharedTimerInterval);
 sharedTimerInterval=null;sharedTimerEnd=0;
 if($("timerCard"))$("timerCard").classList.add("hidden");
 if(notify&&peer)socket.emit("meeting-timer-stop",{to:peer});
}
function renderTimer(){
 const remaining=Math.max(0,Math.ceil((sharedTimerEnd-Date.now())/1000));
 $("timerDisplay").textContent=String(Math.floor(remaining/60)).padStart(2,"0")+":"+String(remaining%60).padStart(2,"0");
 if(remaining<=0){stopSharedTimer(false);setState("Focus timer complete.");}
}
function startSharedTimer(seconds,notify=true){
 seconds=Math.max(30,Math.min(3600,Math.round(seconds)));
 stopSharedTimer(false);sharedTimerEnd=Date.now()+seconds*1000;
 $("liveTools").classList.remove("hidden");$("timerCard").classList.remove("hidden");
 renderTimer();sharedTimerInterval=setInterval(renderTimer,250);
 if(notify&&peer)socket.emit("meeting-timer-start",{to:peer,seconds});
}
$("focusTimer").onclick=()=>{
 if(!peer)return;
 const minutes=Number(prompt("Set a shared focus timer in minutes (1–60):","5"));
 if(!Number.isFinite(minutes)||minutes<1||minutes>60)return;
 startSharedTimer(minutes*60,true);
};
$("stopTimer").onclick=()=>stopSharedTimer(true);
socket.on("meeting-timer-start",({from,seconds})=>{
 if(from!==peer||!Number.isFinite(seconds))return;
 startSharedTimer(seconds,false);setState("Your partner started a shared focus timer.");
});
socket.on("meeting-timer-stop",({from})=>{if(from===peer)stopSharedTimer(false);});

/* WorldBoard: shared, in-app collaborative canvas. It never controls the device or other tabs. */
const boardCanvas=$("boardCanvas"),boardCtx=boardCanvas.getContext("2d");
let boardDrawing=false,lastBoardPoint=null,boardLastEmit=0;
function resizeBoard(){
 const rect=boardCanvas.getBoundingClientRect();if(!rect.width||!rect.height)return;
 const ratio=Math.min(window.devicePixelRatio||1,2);
 const snapshot=document.createElement("canvas");snapshot.width=boardCanvas.width;snapshot.height=boardCanvas.height;
 if(snapshot.width&&snapshot.height)snapshot.getContext("2d").drawImage(boardCanvas,0,0);
 boardCanvas.width=Math.round(rect.width*ratio);boardCanvas.height=Math.round(rect.height*ratio);
 boardCtx.setTransform(ratio,0,0,ratio,0,0);boardCtx.lineCap="round";boardCtx.lineJoin="round";
 if(snapshot.width&&snapshot.height)boardCtx.drawImage(snapshot,0,0,snapshot.width,snapshot.height,0,0,rect.width,rect.height);
}
function boardPoint(e){const r=boardCanvas.getBoundingClientRect();return{x:(e.clientX-r.left)/r.width,y:(e.clientY-r.top)/r.height};}
function paintBoardSegment(a,b,color,width){
 const r=boardCanvas.getBoundingClientRect();if(!r.width||!r.height)return;
 boardCtx.strokeStyle=/^#[0-9a-f]{6}$/i.test(color)?color:"#7c6cff";
 boardCtx.lineWidth=Math.max(2,Math.min(14,Number(width)||4));
 boardCtx.beginPath();boardCtx.moveTo(a.x*r.width,a.y*r.height);boardCtx.lineTo(b.x*r.width,b.y*r.height);boardCtx.stroke();
}
function boardStart(e){
 if(!peer||!pc||pc.connectionState!=="connected")return;
 boardDrawing=true;lastBoardPoint=boardPoint(e);boardCanvas.setPointerCapture?.(e.pointerId);
 paintBoardSegment(lastBoardPoint,lastBoardPoint,$("boardColor").value,4);
}
function boardMove(e){
 if(!boardDrawing||!lastBoardPoint)return;
 const next=boardPoint(e),color=$("boardColor").value;
 paintBoardSegment(lastBoardPoint,next,color,4);
 socket.emit("board-stroke",{to:peer,a:lastBoardPoint,b:next,color,width:4});
 lastBoardPoint=next;
}
function boardStop(){boardDrawing=false;lastBoardPoint=null;}
boardCanvas.addEventListener("pointerdown",boardStart);
boardCanvas.addEventListener("pointermove",boardMove);
boardCanvas.addEventListener("pointerup",boardStop);
boardCanvas.addEventListener("pointercancel",boardStop);
boardCanvas.addEventListener("lostpointercapture",boardStop);
$("toggleBoard").onclick=()=>{
 if(!peer)return setState("Start a meeting to use WorldBoard.");
 const opening=$("worldBoard").classList.contains("hidden");
 $("worldBoard").classList.toggle("hidden",!opening);
 $("toggleBoard").classList.toggle("active",opening);
 if(opening)requestAnimationFrame(resizeBoard);
};
$("boardClose").onclick=()=>{$("worldBoard").classList.add("hidden");$("toggleBoard").classList.remove("active");};
$("boardClear").onclick=()=>{
 if(!peer)return;
 boardCtx.clearRect(0,0,boardCanvas.width,boardCanvas.height);
 socket.emit("board-clear",{to:peer});
};
socket.on("board-stroke",({from,a,b,color,width})=>{
 if(from!==peer||!a||!b||![a.x,a.y,b.x,b.y].every(Number.isFinite))return;
 paintBoardSegment({x:Math.max(0,Math.min(1,a.x)),y:Math.max(0,Math.min(1,a.y))},{x:Math.max(0,Math.min(1,b.x)),y:Math.max(0,Math.min(1,b.y))},color,width);
});
socket.on("board-clear",({from})=>{
 if(from!==peer)return;
 boardCtx.clearRect(0,0,boardCanvas.width,boardCanvas.height);
});
window.addEventListener("resize",()=>{if(!$("worldBoard").classList.contains("hidden"))resizeBoard();});

$("logout").onclick=()=>{
 const token=localStorage.getItem("worldcall_remember_token");
 localStorage.removeItem("worldcall_remember_token");
 if(socket.connected)socket.timeout(3000).emit("logout",{token},()=>location.reload());
 else location.reload();
};


// WorldCall room personalisation, invite links, focus and rejoin.
const preferenceKey=()=>me?"worldcall_preferences_"+me.number:"worldcall_preferences";
function readPreferences(){try{return JSON.parse(localStorage.getItem(preferenceKey())||"{}");}catch(e){return {};}}
function applyRoomPreferences(){
 const p=readPreferences();
 $("roomTheme").value=p.theme||"aurora";$("stageBackground").value=p.background||"default";
 $("personalStatus").value=p.status||"";$("lowDataMode").checked=!!p.lowData;
 document.body.dataset.roomTheme=p.theme||"aurora";document.body.dataset.stageBackground=p.background||"default";
 document.body.classList.toggle("focus-mode",!!p.focus);
 $("focusMode").setAttribute("aria-pressed",String(!!p.focus));$("focusMode").textContent="◎ Focus mode: "+(p.focus?"on":"off");
 const last=localStorage.getItem("worldcall_last_peer");
 $("rejoinLast").disabled=!/^\d{8}$/.test(last||"")||last===me?.number;
}
function savePreferences(patch){const next={...readPreferences(),...patch};localStorage.setItem(preferenceKey(),JSON.stringify(next));return next;}
async function applyLowDataToVideo(){
 if(!screenSender)return;
 try{
  const params=screenSender.getParameters();
  if(!params.encodings||!params.encodings.length)params.encodings=[{}];
  params.encodings[0].maxBitrate=readPreferences().lowData?280000:1500000;
  params.encodings[0].maxFramerate=readPreferences().lowData?10:24;
  await screenSender.setParameters(params);
 }catch(e){console.warn("Could not apply video data preference",e);}
}
["roomTheme","stageBackground"].forEach(id=>$(id).addEventListener("change",()=>{
 const key=id==="roomTheme"?"theme":"background";savePreferences({[key]:$(id).value});applyRoomPreferences();
 $("personaliseMessage").textContent="Room appearance updated on this device.";
}));
$("saveStatus").onclick=()=>{const status=$("personalStatus").value.trim().slice(0,60);savePreferences({status});$("personaliseMessage").textContent=status?"Status saved on this device.":"Status cleared.";};
$("focusMode").onclick=()=>{const enabled=!document.body.classList.contains("focus-mode");savePreferences({focus:enabled});applyRoomPreferences();$("personaliseMessage").textContent=enabled?"Focus mode is on. Chat and extra panels are tucked away.":"Focus mode is off.";};
$("soundToggle").onchange=()=>{savePreferences({sounds:$("soundToggle").checked});};
$("lowDataMode").onchange=()=>{savePreferences({lowData:$("lowDataMode").checked});applyLowDataToVideo();$("personaliseMessage").textContent=$("lowDataMode").checked?"Low-data preference saved. Video bitrate controls are part of a later media upgrade.":"Low-data preference turned off.";};
$("copyInvite").onclick=async()=>{
 if(!me)return;const url=new URL(location.href);url.search="";url.hash="";url.searchParams.set("friend",me.number);
 try{await navigator.clipboard.writeText(url.toString());$("personaliseMessage").textContent="Invite link copied. The recipient can sign in and call your WorldCall ID.";}
 catch(e){$("personaliseMessage").textContent="Browser blocked copying. Share your WorldCall ID: "+me.number;}
};
$("rejoinLast").onclick=()=>{const last=localStorage.getItem("worldcall_last_peer");if(/^\d{8}$/.test(last||"")){$("dial").value=last;startCall(last);}};


/* Live diagnostics: connection stats come from RTCPeerConnection.getStats().
   CPU/GPU utilisation is intentionally not guessed; browsers do not expose it to ordinary sites. */
function readGraphicsAdapter(){
 try{
  const canvas=document.createElement("canvas");
  const gl=canvas.getContext("webgl")||canvas.getContext("experimental-webgl");
  if(!gl)return "WebGL unavailable";
  const ext=gl.getExtension("WEBGL_debug_renderer_info");
  const renderer=ext?gl.getParameter(ext.UNMASKED_RENDERER_WEBGL):gl.getParameter(gl.RENDERER);
  const result=String(renderer||"Browser-managed graphics").replace(/\\s+/g," ").trim();
  gl.getExtension("WEBGL_lose_context")?.loseContext();
  return result.length>52?result.slice(0,49)+"…":result;
 }catch(e){return "Hidden by browser";}
}
function initialiseHardwareReadings(){
 const cores=Number(navigator.hardwareConcurrency)||0;
 $("cpuInfo").textContent=cores?cores+" logical threads":"Not exposed";
 $("ramInfo").textContent=navigator.deviceMemory?"≈ "+navigator.deviceMemory+" GB reported":"Not exposed";
 $("gpuInfo").textContent=readGraphicsAdapter();
 $("cpuLoadInfo").textContent="CPU utilisation: not available to websites";
 $("gpuLoadInfo").textContent="GPU utilisation: not available to websites";
}
function runUiFpsMonitor(now){
 uiFpsFrame=requestAnimationFrame(runUiFpsMonitor);
 if(!uiFpsLast)uiFpsLast=now;
 uiFpsCount++;
 const elapsed=now-uiFpsLast;
 if(elapsed>=1000){
  uiFpsValue=Math.round(uiFpsCount*1000/elapsed);
  $("uiFpsMetric").textContent=uiFpsValue+" FPS";
  uiFpsCount=0;uiFpsLast=now;
 }
}
function addPerfPoint(key,value){
 const list=perfSeries[key];
 list.push(Number.isFinite(value)?value:null);
 if(list.length>48)list.shift();
}
function drawPerfChart(id,series,suffix){
 const canvas=$(id);if(!canvas)return;
 const width=Math.max(240,canvas.clientWidth||420),height=Math.max(90,canvas.clientHeight||112);
 const ratio=Math.min(window.devicePixelRatio||1,2);
 if(canvas.width!==Math.round(width*ratio)||canvas.height!==Math.round(height*ratio)){
  canvas.width=Math.round(width*ratio);canvas.height=Math.round(height*ratio);
 }
 const ctx=canvas.getContext("2d");ctx.setTransform(ratio,0,0,ratio,0,0);ctx.clearRect(0,0,width,height);
 const left=8,right=8,top=9,bottom=16,plotW=width-left-right,plotH=height-top-bottom;
 ctx.strokeStyle="#343b32";ctx.lineWidth=1;
 for(let i=0;i<3;i++){const y=top+(plotH*i/2);ctx.beginPath();ctx.moveTo(left,y);ctx.lineTo(width-right,y);ctx.stroke();}
 const values=series.filter(Number.isFinite);
 if(!values.length){ctx.fillStyle="#858d80";ctx.font="11px system-ui";ctx.fillText("Waiting for live samples",left+5,top+plotH/2);return;}
 const max=Math.max(1,...values)*1.18;
 ctx.strokeStyle="#c6ed69";ctx.lineWidth=2;ctx.lineJoin="round";ctx.lineCap="round";ctx.beginPath();
 let started=false;
 series.forEach((value,index)=>{
  if(!Number.isFinite(value)){started=false;return;}
  const x=left+(series.length<=1?plotW:plotW*index/(series.length-1));
  const y=top+plotH-(Math.max(0,value)/max)*plotH;
  if(!started){ctx.moveTo(x,y);started=true;}else ctx.lineTo(x,y);
 });
 ctx.stroke();
 ctx.fillStyle="#aeb6a8";ctx.font="9px system-ui";ctx.fillText(max.toFixed(max<10?1:0)+" "+suffix,left, height-3);
}
function redrawPerfCharts(){
 drawPerfChart("pingChart",perfSeries.ping,"ms");
 drawPerfChart("bandwidthChart",perfSeries.bandwidth,"Mbps");
 drawPerfChart("fpsChart",perfSeries.fps,"FPS");
}
function setPerfIdle(){
 $("perfConnection").innerHTML="<i></i> Waiting for call";
 $("pingMetric").textContent="— ms";$("pingQuality").textContent="Waiting for connection";
 $("jitterMetric").textContent="— ms";$("lossMetric").textContent="— %";
 $("downloadMetric").textContent="— Mbps";$("uploadMetric").textContent="— Mbps";
 $("videoFpsMetric").textContent="— / —";$("resolutionMetric").textContent="—";
 $("perfNote").textContent="Connection statistics appear when a meeting is connected. CPU/GPU utilisation is not exposed by standard browser APIs.";
 perfSeries={ping:[],bandwidth:[],fps:[]};perfPrevious.clear();redrawPerfCharts();
}
function startPerfMonitoring(){
 if(perfTimer)clearInterval(perfTimer);
 perfPrevious.clear();
 $("perfConnection").innerHTML="<i></i> Collecting live stats";
 $("perfNote").textContent="Sampling the current WebRTC connection. Values update about once per second.";
 samplePeerStats();
 perfTimer=setInterval(samplePeerStats,1000);
}
function stopPerfMonitoring(){
 if(perfTimer){clearInterval(perfTimer);perfTimer=null;}
 setPerfIdle();
}
async function samplePeerStats(){
 const connection=pc;
 if(!connection||connection.connectionState!=="connected"){return;}
 try{
  const report=await connection.getStats();
  let selectedPair=null,transportPairId=null;
  const inboundVideo=[],outboundVideo=[],inboundMedia=[];
  let bytesDown=0,bytesUp=0,loss=0,received=0,jitterMax=0;
  for(const stat of report.values()){
   if(stat.type==="transport"&&stat.selectedCandidatePairId)transportPairId=stat.selectedCandidatePairId;
  }
  if(transportPairId)selectedPair=report.get(transportPairId)||null;
  if(!selectedPair){
   for(const stat of report.values()){
    if(stat.type==="candidate-pair"&&(stat.selected===true||(stat.nominated===true&&stat.state==="succeeded"))){
     selectedPair=stat;if(stat.selected===true)break;
    }
   }
  }
  for(const stat of report.values()){
   const kind=stat.kind||stat.mediaType||"";
   const prev=perfPrevious.get(stat.id);
   const dt=prev&&stat.timestamp>prev.timestamp?(stat.timestamp-prev.timestamp)/1000:0;
   if(stat.type==="inbound-rtp"){
    inboundMedia.push(stat);
    if(Number.isFinite(stat.bytesReceived)&&dt>0&&Number.isFinite(prev.bytesReceived))bytesDown+=Math.max(0,(stat.bytesReceived-prev.bytesReceived)*8/dt);
    if(kind==="video")inboundVideo.push({stat,prev,dt});
    const lost=Number(stat.packetsLost)||0,got=Number(stat.packetsReceived)||0;
    loss+=Math.max(0,lost);received+=Math.max(0,got);
    if(Number.isFinite(stat.jitter))jitterMax=Math.max(jitterMax,stat.jitter*1000);
   }else if(stat.type==="outbound-rtp"&&!stat.isRemote){
    if(Number.isFinite(stat.bytesSent)&&dt>0&&Number.isFinite(prev.bytesSent))bytesUp+=Math.max(0,(stat.bytesSent-prev.bytesSent)*8/dt);
    if(kind==="video")outboundVideo.push({stat,prev,dt});
   }
   if(["inbound-rtp","outbound-rtp"].includes(stat.type)){
    perfPrevious.set(stat.id,{
     timestamp:stat.timestamp,bytesReceived:stat.bytesReceived,bytesSent:stat.bytesSent,
     framesDecoded:stat.framesDecoded,framesEncoded:stat.framesEncoded
    });
   }
  }
  const fpsFor=(items,field)=>{
   if(!items.length)return null;
   return Math.max(0,...items.map(({stat,prev,dt})=>{
    if(Number.isFinite(stat.framesPerSecond)&&stat.framesPerSecond>0)return stat.framesPerSecond;
    const current=Number(stat[field]),before=Number(prev?.[field]);
    return dt>0&&Number.isFinite(current)&&Number.isFinite(before)?Math.max(0,(current-before)/dt):0;
   }));
  };
  const rxFps=fpsFor(inboundVideo,"framesDecoded"),txFps=fpsFor(outboundVideo,"framesEncoded");
  const ping=Number.isFinite(selectedPair?.currentRoundTripTime)?selectedPair.currentRoundTripTime*1000:null;
  const jitter=inboundMedia.length?jitterMax:null;
  const lossPct=received+loss>0?loss/(received+loss)*100:null;
  const down=bytesDown/1000000,up=bytesUp/1000000;
  $("perfConnection").innerHTML="<i></i> Connected · live";
  $("pingMetric").textContent=ping===null?"— ms":Math.round(ping)+" ms";
  $("pingQuality").textContent=ping===null?"ICE route not reported":ping<70?"Very good":ping<130?"Good":ping<220?"Fair":"High latency";
  $("jitterMetric").textContent=jitter===null?"— ms":jitter.toFixed(1)+" ms";
  $("lossMetric").textContent=lossPct===null?"— %":lossPct.toFixed(2)+" %";
  $("downloadMetric").textContent=down.toFixed(2)+" Mbps";
  $("uploadMetric").textContent=up.toFixed(2)+" Mbps";
  $("videoFpsMetric").textContent=(rxFps===null?"—":Math.round(rxFps))+" / "+(txFps===null?"—":Math.round(txFps));
  const rx=inboundVideo[0]?.stat,tx=outboundVideo[0]?.stat;
  const rxSize=rx?.frameWidth&&rx?.frameHeight?rx.frameWidth+"×"+rx.frameHeight:"—";
  const txSize=tx?.frameWidth&&tx?.frameHeight?tx.frameWidth+"×"+tx.frameHeight:"—";
  $("resolutionMetric").textContent=rxSize+" / "+txSize;
  if(ping!==null)addPerfPoint("ping",ping);
  addPerfPoint("bandwidth",down+up);
  if(rxFps!==null||txFps!==null)addPerfPoint("fps",Math.max(rxFps||0,txFps||0));
  redrawPerfCharts();
  $("perfNote").textContent="Live WebRTC statistics · Ping is connection round-trip time; bandwidth is media traffic, not your full internet speed. CPU/GPU load percentages are restricted by the browser.";
 }catch(e){
  $("perfConnection").innerHTML="<i></i> Stats unavailable";
  $("perfNote").textContent="The browser could not read live connection statistics: "+(e.message||"unknown error");
 }
}

/* Camera, microphone and speaker choices */
async function switchCameraDevice(){
 if(!videoEnabled||!pc||!screenSender||screenStream)return;
 let fresh=null;
 try{
  const constraints={width:{ideal:1280},height:{ideal:720},facingMode:"user"};
  const id=$("cameraInput").value;if(id)constraints.deviceId={exact:id};
  fresh=await navigator.mediaDevices.getUserMedia({audio:false,video:constraints});
  const track=fresh.getVideoTracks()[0];await screenSender.replaceTrack(track);
  const old=cameraStream;cameraStream=fresh;$("localVideo").srcObject=fresh;$("localVideo").play().catch(()=>{});
  old?.getTracks().forEach(t=>t.stop());setState("Camera changed.");
 }catch(e){fresh?.getTracks().forEach(t=>t.stop());setState("Could not switch camera: "+e.message);}
}
async function switchMicrophoneDevice(){
 if(!pc||!localStream)return;
 let fresh=null;
 try{
  const id=$("audioInput").value;
  fresh=await getMic();
  const track=fresh.getAudioTracks()[0],sender=pc.getSenders().find(item=>item.track?.kind==="audio");
  if(!track||!sender)throw new Error("Microphone sender is not ready. Rejoin the meeting and try again.");
  // Rebuild the mixed microphone + shared-tab track around the newly selected mic.
  const remixSharedAudio=!!screenAudioContext&&!!screenStream;
  if(remixSharedAudio)await stopScreenAudioMix();
  await sender.replaceTrack(track);track.enabled=!muted;
  localStream.getAudioTracks().forEach(old=>{localStream.removeTrack(old);old.stop();});
  localStream.addTrack(track);
  if(remixSharedAudio){
   try{await startScreenAudioMix(screenStream);}
   catch(error){console.warn("Could not reconnect shared-tab audio after changing microphones",error);setState("Microphone changed. Shared-tab audio could not be reconnected.");return;}
  }
  setState("Microphone changed.");
 }catch(e){fresh?.getTracks().forEach(t=>t.stop());setState("Could not switch microphone: "+e.message);}
}
async function applyAudioOutput(){
 const id=$("audioOutput")?.value;
 const elements=[$("remoteAudio"),$("remoteVideo")].filter(Boolean);
 if(!id)return;
 if(elements.some(el=>typeof el.setSinkId!=="function")){
  $("personaliseMessage").textContent="This browser does not support speaker selection. Audio will use its default output.";
  return;
 }
 try{await Promise.all(elements.map(el=>el.setSinkId(id)));$("personaliseMessage").textContent="Speaker output changed.";}
 catch(e){$("personaliseMessage").textContent="Could not change speaker: "+e.message;}
}
initialiseHardwareReadings();
if(!uiFpsFrame)uiFpsFrame=requestAnimationFrame(runUiFpsMonitor);
window.addEventListener("resize",redrawPerfCharts);


// WorldCall universal PWA installation flow.
let deferredWorldCallInstall = null;
const worldCallInstallButton = $("installApp");
const worldCallInstallStatus = $("installStatus");
const worldCallInstallDialog = $("installHelpDialog");
const worldCallInstallSteps = $("installHelpSteps");
const worldCallInstallIntro = $("installHelpIntro");
const worldCallCloseInstallHelp = $("closeInstallHelp");

function isWorldCallStandalone(){
 return window.matchMedia?.("(display-mode: standalone)").matches===true ||
        window.matchMedia?.("(display-mode: window-controls-overlay)").matches===true ||
        navigator.standalone===true;
}
function updateWorldCallInstallButton(){
 if(!worldCallInstallButton)return;
 worldCallInstallButton.hidden=isWorldCallStandalone();
 if(isWorldCallStandalone()&&worldCallInstallStatus){
  worldCallInstallStatus.textContent="WorldCall is installed on this device.";
 }
}
function worldCallInstallGuide(){
 const ua=navigator.userAgent||"";
 const isIOS=/iPhone|iPad|iPod/i.test(ua) || (navigator.platform==="MacIntel" && navigator.maxTouchPoints>1);
 const isAndroid=/Android/i.test(ua);
 const isMac=/Macintosh|Mac OS X/i.test(ua) && !isIOS;
 let intro="Your browser does not expose a one-tap installation prompt right now. You can still add WorldCall using its browser installation option.";
 let steps=[];
 if(isIOS){
  intro="On iPhone or iPad, use the Share menu to add WorldCall to your Home Screen.";
  steps=["Open this WorldCall page in your browser.","Tap the Share button.","Choose “Add to Home Screen”. If shown, keep “Open as Web App” enabled.","Tap “Add”. WorldCall will appear on your Home Screen."];
 }else if(isAndroid){
  intro="Add WorldCall from your browser menu. It may say Install app or Add to Home screen.";
  steps=["Open the browser menu (⋮).","Choose “Install app” or “Add to Home screen”.","Review the browser confirmation and tap “Install” or “Add”."];
 }else if(isMac){
  intro="On macOS, installation is available from supported browsers.";
  steps=["In Safari, choose File → Add to Dock.","In Chrome or Edge, select the Install icon near the address bar or choose Install WorldCall from the browser menu.","Confirm the browser prompt. WorldCall will open in its own app window."];
 }else{
  intro="On desktop, use your browser's built-in app installation option.";
  steps=["In Chrome or Edge, select the Install icon near the address bar or open the browser menu.","Choose “Install WorldCall” or “Install this site as an app”.","Confirm the browser prompt. WorldCall will appear with your other apps."];
 }
 return {intro,steps};
}
function showWorldCallInstallGuide(){
 if(!worldCallInstallDialog)return;
 const guide=worldCallInstallGuide();
 if(worldCallInstallIntro)worldCallInstallIntro.textContent=guide.intro;
 if(worldCallInstallSteps){
  worldCallInstallSteps.replaceChildren();
  guide.steps.forEach(step=>{
   const li=document.createElement("li");
   li.textContent=step;
   worldCallInstallSteps.append(li);
  });
 }
 if(typeof worldCallInstallDialog.showModal==="function"){
  if(!worldCallInstallDialog.open)worldCallInstallDialog.showModal();
 }else{
  window.alert(guide.intro+" "+guide.steps.join(" "));
 }
}
window.addEventListener("beforeinstallprompt",event=>{
 event.preventDefault();
 deferredWorldCallInstall=event;
 updateWorldCallInstallButton();
});
window.addEventListener("appinstalled",()=>{
 deferredWorldCallInstall=null;
 if(worldCallInstallStatus)worldCallInstallStatus.textContent="WorldCall has been installed.";
 updateWorldCallInstallButton();
});
if(worldCallInstallButton){
 worldCallInstallButton.addEventListener("click",async()=>{
  if(isWorldCallStandalone())return;
  const installEvent=deferredWorldCallInstall;
  if(!installEvent){
   showWorldCallInstallGuide();
   return;
  }
  deferredWorldCallInstall=null;
  worldCallInstallButton.setAttribute("aria-disabled","true");
  try{
   await installEvent.prompt();
   const choice=await installEvent.userChoice;
   if(worldCallInstallStatus){
    worldCallInstallStatus.textContent=choice?.outcome==="accepted"
     ?"WorldCall installation accepted. Look for its icon in your apps."
     :"Installation was cancelled. You can try again from your browser menu.";
    worldCallInstallStatus.focus();
   }
  }catch(error){
   showWorldCallInstallGuide();
   console.warn("WorldCall installation prompt unavailable",error);
  }finally{
   worldCallInstallButton.removeAttribute("aria-disabled");
   updateWorldCallInstallButton();
  }
 });
}
if(worldCallCloseInstallHelp&&worldCallInstallDialog){
 worldCallCloseInstallHelp.addEventListener("click",()=>worldCallInstallDialog.close());
 worldCallInstallDialog.addEventListener("click",event=>{
  if(event.target===worldCallInstallDialog)worldCallInstallDialog.close();
 });
}
updateWorldCallInstallButton();


/* WorldCall PlayTogether */
function renderPlayPlayerSearchResults(players,parties){
  const root=$("playPlayerSearchResults");root.replaceChildren();
  const owned=(parties||[]).filter(p=>p.owner===me?.number);
  if(!players.length){const empty=document.createElement("small");empty.className="play-hint";empty.textContent="No discoverable players found. Try another gamer tag or game.";root.append(empty);return;}
  players.forEach(player=>{
   const card=document.createElement("div");card.className="play-player-card";
   const info=document.createElement("div");info.className="play-player-info";
   const tag=document.createElement("b");tag.textContent=player.gamerTag;
   const detail=document.createElement("small");detail.textContent=[player.game||"Game not set",player.platform,player.status].filter(Boolean).join(" · ");
   info.append(tag,detail);card.append(info);
   if(owned.length){
    const controls=document.createElement("div");controls.className="play-player-actions";
    const partySelect=document.createElement("select");partySelect.setAttribute("aria-label","Choose party to invite this player to");
    owned.forEach(p=>{const option=document.createElement("option");option.value=p.id;option.textContent=p.name;partySelect.append(option);});
    const invite=document.createElement("button");invite.type="button";invite.className="secondary";invite.textContent="Invite";
    invite.onclick=()=>{invite.disabled=true;socket.timeout(10000).emit("invite-game-party-member",{partyId:partySelect.value,number:player.number},(err,result)=>{invite.disabled=false;if(err||!result?.ok)return setState(result?.error||"Invitation could not be sent.");setState("Invitation sent to "+player.gamerTag+".");});};
    controls.append(partySelect,invite);card.append(controls);
   }else{const note=document.createElement("small");note.className="play-hint";note.textContent="Create a party to invite this player.";card.append(note);}
   root.append(card);
  });
 }
 function renderPlayInvitations(invitations){
 const root=$("playPartyInvitations");root.replaceChildren();$("playInviteCount").textContent=String(invitations.length);
 invitations.forEach(inv=>{
  const card=document.createElement("div");card.className="play-invite-card";
  const title=document.createElement("b");title.textContent=inv.partyName;
  const detail=document.createElement("small");detail.textContent="Invited by "+inv.inviterName+" · "+inv.game;
  const actions=document.createElement("div");
  const accept=document.createElement("button");accept.type="button";accept.className="secondary";accept.textContent="Accept";
  const decline=document.createElement("button");decline.type="button";decline.className="play-party-leave";decline.textContent="Decline";
  const respond=(yes,button)=>{button.disabled=true;socket.timeout(10000).emit("respond-game-party-invite",{inviteId:inv.id,accept:yes},(e,r)=>{if(e||!r?.ok){button.disabled=false;return setState(r?.error||"Could not respond to invite.");}setState(yes?"Party invitation accepted.":"Invitation declined.");loadPlayTogether();});};
  accept.onclick=()=>respond(true,accept);decline.onclick=()=>respond(false,decline);actions.append(accept,decline);card.append(title,detail,actions);root.append(card);
 });
 if(!invitations.length){const empty=document.createElement("small");empty.className="play-hint";empty.textContent="No pending invitations.";root.append(empty);}
}
let playPartyCountdownTimer=null;
function renderPlayParties(parties){
 const root=$("playPartyList");root.replaceChildren();if(playPartyCountdownTimer)clearInterval(playPartyCountdownTimer);
 if(!parties?.length){const empty=document.createElement("p");empty.className="empty-note";empty.textContent="No active parties yet. Create one or join with an invite code.";root.append(empty);return;}
 parties.forEach(p=>{
  const card=document.createElement("div");card.className="play-party-card";
  const top=document.createElement("div");top.className="play-party-top";const title=document.createElement("b");title.textContent=p.name;const count=document.createElement("small");count.textContent=p.memberCount+"/8";top.append(title,count);
  const game=document.createElement("p");game.textContent=p.game+" · "+p.platform;
  const roster=document.createElement("div");roster.className="play-party-roster";(p.members||[]).forEach(m=>{const chip=document.createElement("span");chip.className=m.ready?"play-party-member ready":"play-party-member";chip.textContent=m.name+(m.role==="owner"?" · host":"")+(m.ready?" · READY":" · NOT READY");roster.append(chip);});
  const code=document.createElement("div");code.className="play-party-code";const label=document.createElement("span");label.textContent="INVITE CODE";const value=document.createElement("b");value.textContent=p.inviteCode;const copy=document.createElement("button");copy.type="button";copy.className="space-manage-button";copy.textContent="Copy";copy.onclick=()=>navigator.clipboard?.writeText(p.inviteCode).then(()=>setState("Party code copied."),()=>setState("Browser blocked clipboard access."));code.append(label,value,copy);card.append(top,game,roster,code);
  const readyCount=(p.members||[]).filter(m=>m.ready).length;
  const readyPanel=document.createElement("div");readyPanel.className="play-party-ready-panel";
  const readyMeta=document.createElement("div");readyMeta.className="play-party-ready-meta";readyMeta.textContent=readyCount+"/"+p.memberCount+" PLAYERS READY";
  const progress=document.createElement("div");progress.className="play-party-ready-track";const progressFill=document.createElement("span");progressFill.style.width=(p.memberCount?Math.round(readyCount/p.memberCount*100):0)+"%";progress.append(progressFill);
  const readyActions=document.createElement("div");readyActions.className="play-party-ready-actions";
  const myMember=(p.members||[]).find(m=>m.number===me?.number);
  const readyButton=document.createElement("button");readyButton.type="button";readyButton.className=myMember?.ready?"secondary":"primary";readyButton.textContent=myMember?.ready?"I'm not ready":"I'm ready";
  readyButton.onclick=()=>{readyButton.disabled=true;socket.timeout(10000).emit("set-game-party-ready",{partyId:p.id,ready:!myMember?.ready},(err,result)=>{readyButton.disabled=false;if(err||!result?.ok)return setState(result?.error||"Ready status could not be saved.");loadPlayTogether();});};
  readyActions.append(readyButton);
  if(p.owner===me?.number){const launch=document.createElement("button");launch.type="button";launch.className="play-party-launch";launch.textContent="START MATCH ↗";launch.disabled=p.memberCount<2||readyCount!==p.memberCount;launch.onclick=()=>{launch.disabled=true;socket.timeout(10000).emit("start-game-party-match",{partyId:p.id},(err,result)=>{if(err||!result?.ok){launch.disabled=false;return setState(result?.error||"Could not start countdown.");}loadPlayTogether();});};readyActions.append(launch);}
  readyPanel.append(readyMeta,progress,readyActions);
  const launchStatus=document.createElement("p");launchStatus.className="play-party-launch-status";launchStatus.dataset.launchAt=p.launchAt?String(new Date(p.launchAt).getTime()):"";readyPanel.append(launchStatus);
  card.append(readyPanel);
  const events=document.createElement("div");events.className="play-party-events";
  const eventsHead=document.createElement("div");eventsHead.className="play-events-heading";const eventsLabel=document.createElement("b");eventsLabel.textContent="UPCOMING SESSIONS";const eventsCount=document.createElement("small");eventsCount.textContent=String((p.events||[]).length);eventsHead.append(eventsLabel,eventsCount);events.append(eventsHead);
  (p.events||[]).forEach(ev=>{
   const eventCard=document.createElement("div");eventCard.className="play-event-card";
   const eventTop=document.createElement("div");eventTop.className="play-event-top";const eventName=document.createElement("b");eventName.textContent=ev.title;const eventDate=document.createElement("small");eventDate.textContent=new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short"}).format(new Date(ev.startsAt));eventTop.append(eventName,eventDate);
   const attendance=document.createElement("small");attendance.className="play-event-attendance";attendance.textContent="Going "+ev.goingCount+" · Maybe "+ev.maybeCount;
   const responses=document.createElement("div");responses.className="play-event-responses";
   [["going","Going"],["maybe","Maybe"],["not_going","Can't go"]].forEach(([value,label])=>{const btn=document.createElement("button");btn.type="button";btn.className=ev.myResponse===value?"primary":"secondary";btn.textContent=label;btn.onclick=()=>{btn.disabled=true;socket.timeout(10000).emit("respond-game-party-event",{eventId:ev.id,response:value},(err,result)=>{btn.disabled=false;if(err||!result?.ok)return setState(result?.error||"RSVP could not be saved.");loadPlayTogether();});};responses.append(btn);});
   eventCard.append(eventTop,attendance,responses);
   if(p.owner===me?.number){const cancel=document.createElement("button");cancel.type="button";cancel.className="play-event-cancel";cancel.textContent="Cancel session";cancel.onclick=()=>{if(!confirm("Cancel this scheduled session?"))return;cancel.disabled=true;socket.timeout(10000).emit("cancel-game-party-event",{eventId:ev.id},(err,result)=>{cancel.disabled=false;if(err||!result?.ok)return setState(result?.error||"Session could not be cancelled.");loadPlayTogether();setState("Session cancelled.");});};eventCard.append(cancel);}
   events.append(eventCard);
  });
  if(p.owner===me?.number){
   const schedule=document.createElement("button");schedule.type="button";schedule.className="play-schedule-button";schedule.textContent="＋ Schedule a session";
   const form=document.createElement("form");form.className="play-event-form hidden";
   const titleInput=document.createElement("input");titleInput.maxLength=60;titleInput.placeholder="Session title (e.g. Friday ranked)";
   const timeInput=document.createElement("input");timeInput.type="datetime-local";timeInput.setAttribute("aria-label","Session date and time");
   const submit=document.createElement("button");submit.type="submit";submit.className="primary";submit.textContent="Create session";
   form.append(titleInput,timeInput,submit);schedule.onclick=()=>{form.classList.toggle("hidden");if(!form.classList.contains("hidden"))titleInput.focus();};
   form.onsubmit=e=>{e.preventDefault();const title=titleInput.value.trim(),startsAt=timeInput.value?new Date(timeInput.value).toISOString():"";if(title.length<3||!startsAt)return setState("Enter a title and choose a date and time.");submit.disabled=true;socket.timeout(10000).emit("create-game-party-event",{partyId:p.id,title,startsAt},(err,result)=>{submit.disabled=false;if(err||!result?.ok)return setState(result?.error||"Session could not be scheduled.");setState("Gaming session scheduled.");loadPlayTogether();});};
   events.append(schedule,form);
  }
  card.append(events);

  const polls=document.createElement("div");polls.className="play-party-polls";
  const pollsHead=document.createElement("div");pollsHead.className="play-events-heading";const pollsLabel=document.createElement("b");pollsLabel.textContent="PARTY POLLS";const pollsCount=document.createElement("small");pollsCount.textContent=String((p.polls||[]).length);pollsHead.append(pollsLabel,pollsCount);polls.append(pollsHead);
  (p.polls||[]).forEach(poll=>{
   const pollCard=document.createElement("div");pollCard.className="play-poll-card";
   const question=document.createElement("b");question.className="play-poll-question";question.textContent=poll.question;
   const meta=document.createElement("small");meta.className="play-poll-meta";meta.textContent=poll.totalVotes+" vote"+(poll.totalVotes===1?"":"s")+" · "+(poll.myOption?"You can change your vote":"Choose an option");
   pollCard.append(question,meta);
   (poll.options||[]).forEach(option=>{
    const button=document.createElement("button");button.type="button";button.className="play-poll-option"+(poll.myOption===option.id?" selected":"");
    const label=document.createElement("span");label.textContent=option.label;
    const percent=poll.totalVotes?Math.round(option.votes/poll.totalVotes*100):0;
    const count=document.createElement("small");count.textContent=option.votes+" · "+percent+"%";
    const bar=document.createElement("span");bar.className="play-poll-bar";const fill=document.createElement("span");fill.style.width=percent+"%";bar.append(fill);
    button.append(label,count,bar);
    button.onclick=()=>{button.disabled=true;socket.timeout(10000).emit("vote-game-party-poll",{pollId:poll.id,optionId:option.id},(err,result)=>{button.disabled=false;if(err||!result?.ok)return setState(result?.error||"Vote could not be saved.");loadPlayTogether();});};
    pollCard.append(button);
   });
   polls.append(pollCard);
  });
  const pollForm=document.createElement("form");pollForm.className="play-poll-form";
  const questionInput=document.createElement("input");questionInput.maxLength=120;questionInput.placeholder="Ask your party (e.g. Which map next?)";questionInput.setAttribute("aria-label","Poll question");
  const optionsInput=document.createElement("textarea");optionsInput.rows=3;optionsInput.maxLength=260;optionsInput.placeholder="One option per line (2–6 options)";optionsInput.setAttribute("aria-label","Poll options");
  const createPoll=document.createElement("button");createPoll.type="submit";createPoll.className="secondary";createPoll.textContent="＋ Create poll";
  pollForm.append(questionInput,optionsInput,createPoll);
  pollForm.onsubmit=e=>{e.preventDefault();const options=optionsInput.value.split(String.fromCharCode(10)).map(v=>v.trim()).filter(Boolean);if(questionInput.value.trim().length<5||options.length<2||options.length>6)return setState("Enter a question and 2–6 options, one per line.");createPoll.disabled=true;socket.timeout(10000).emit("create-game-party-poll",{partyId:p.id,question:questionInput.value,options},(err,result)=>{createPoll.disabled=false;if(err||!result?.ok)return setState(result?.error||"Poll could not be created.");questionInput.value="";optionsInput.value="";loadPlayTogether();setState("Party poll created.");});};
  polls.append(pollForm);card.append(polls);
  const chat=document.createElement("div");chat.className="play-party-chat";const chatTitle=document.createElement("b");chatTitle.textContent="PARTY CHAT";const history=document.createElement("div");history.className="play-party-chat-history";
  (p.messages||[]).forEach(m=>{const line=document.createElement("p");const who=document.createElement("b");who.textContent=m.sender===me?.number?"You":m.name;const body=document.createElement("span");body.textContent=m.body;line.append(who,body);history.append(line);});
  const form=document.createElement("form");form.className="play-party-chat-form";const input=document.createElement("input");input.maxLength=500;input.placeholder="Message your party…";input.setAttribute("aria-label","Party chat message");const send=document.createElement("button");send.type="submit";send.textContent="Send";form.append(input,send);form.onsubmit=e=>{e.preventDefault();const body=input.value.trim();if(!body)return;send.disabled=true;socket.timeout(10000).emit("send-game-party-message",{partyId:p.id,body},(err,r)=>{send.disabled=false;if(err||!r?.ok)return setState(r?.error||"Could not send party message.");input.value="";});};chat.append(chatTitle,history,form);card.append(chat);
  if(p.owner===me?.number){const row=document.createElement("div");row.className="play-party-invite";const idInput=document.createElement("input");idInput.inputMode="numeric";idInput.maxLength=8;idInput.placeholder="Friend's 8-digit ID";const invite=document.createElement("button");invite.type="button";invite.className="secondary";invite.textContent="Invite";invite.onclick=()=>{const number=idInput.value.trim();if(!/^\d{8}$/.test(number))return setState("Enter a friend's 8-digit WorldCall ID.");invite.disabled=true;socket.timeout(10000).emit("invite-game-party-member",{partyId:p.id,number},(e,r)=>{invite.disabled=false;if(e||!r?.ok)return setState(r?.error||"Could not send invitation.");idInput.value="";setState(r.message);});};row.append(idInput,invite);card.append(row);}
  const partyVoiceId="party:"+p.id;
   const voiceTools=document.createElement("div");voiceTools.className="play-party-voice-tools";
   const voiceJoin=document.createElement("button");voiceJoin.type="button";voiceJoin.className="secondary";voiceJoin.dataset.partyVoice=partyVoiceId;
   voiceJoin.onclick=()=>{if(groupCallId===partyVoiceId){toggleWorldCallGroupMute();return;}document.querySelector('.wc-game-navigation [data-category="voice"]')?.click();startWorldCallGroupCall(partyVoiceId);};
   const voiceLeave=document.createElement("button");voiceLeave.type="button";voiceLeave.className="play-party-leave";voiceLeave.dataset.partyVoiceLeave=partyVoiceId;voiceLeave.textContent="Leave voice";
   voiceLeave.onclick=()=>{if(groupCallId===partyVoiceId)leaveWorldCallGroupCall();};
   voiceTools.append(voiceJoin,voiceLeave);card.append(voiceTools);
   window.wcRefreshPartyVoiceControls=()=>{
    document.querySelectorAll("[data-party-voice]").forEach(button=>{
     const active=groupCallId===button.dataset.partyVoice;
     button.textContent=active?(groupCallMuted?"Unmute party voice":"Mute party voice"):"Join party voice · 4 max";
     button.disabled=Boolean(groupCallId&&!active);
    });
    document.querySelectorAll("[data-party-voice-leave]").forEach(button=>button.classList.toggle("hidden",groupCallId!==button.dataset.partyVoiceLeave));
   };
   window.wcRefreshPartyVoiceControls();
   const leave=document.createElement("button");leave.type="button";leave.className="play-party-leave";leave.textContent=p.owner===me?.number?"Close party":"Leave party";leave.onclick=()=>{if(!confirm(p.owner===me?.number?"Close this party for everyone?":"Leave this party?"))return;leave.disabled=true;socket.timeout(10000).emit("leave-game-party",{partyId:p.id},(e,r)=>{leave.disabled=false;if(e||!r?.ok)return setState(r?.error||"Could not update party.");loadPlayTogether();setState(r.closed?"Party closed.":"You left the party.");});};card.append(leave);root.append(card);
 });
 const updateCountdowns=()=>$("playPartyList").querySelectorAll("[data-launch-at]").forEach(node=>{const target=Number(node.dataset.launchAt);if(!target){node.textContent="Ready check · waiting for the host";return;}const remaining=Math.max(0,Math.ceil((target-Date.now())/1000));node.textContent=remaining>0?"MATCH STARTS IN "+remaining+"…":"COUNTDOWN COMPLETE · Launch your game when ready.";});
 updateCountdowns();if($("playPartyList").querySelector("[data-launch-at]"))playPartyCountdownTimer=setInterval(updateCountdowns,250);
}
function loadPlayTogether(){
 if(!me)return;socket.timeout(10000).emit("load-playtogether",{},(e,r)=>{if(e||!r?.ok)return setState(r?.error||"PlayTogether could not be loaded.");const p=r.profile||{};$("playGamerTag").value=p.gamer_tag||"";$("playPreferredGame").value=p.preferred_game||"";$("playPlatform").value=p.platform||"PC";$("playStatus").value=p.status||"Online";$("playDiscoverable").checked=p.discoverable===true;$("playProfileStatus").textContent=p.gamer_tag?"Profile saved":"Not set up";window.playTogetherParties=r.parties||[];renderPlayInvitations(r.invitations||[]);renderPlayParties(r.parties||[]);window.wcRefreshGamingOverview?.();});
}
$("savePlayProfile").onclick=()=>{$("savePlayProfile").disabled=true;socket.timeout(10000).emit("save-game-profile",{gamerTag:$("playGamerTag").value,game:$("playPreferredGame").value,platform:$("playPlatform").value,status:$("playStatus").value,discoverable:$("playDiscoverable").checked},(e,r)=>{$("savePlayProfile").disabled=false;if(e||!r?.ok)return setState(r?.error||"Gaming profile could not be saved.");$("playProfileStatus").textContent="Saved";setState(r.profile.discoverable?"Gaming profile saved and discoverable.":"Gaming profile saved privately.");});};
 $("searchPlayPlayers").onclick=()=>{const query=$("playPlayerSearchQuery").value.trim();if(query.length<2)return setState("Enter at least 2 characters to search.");$("searchPlayPlayers").disabled=true;socket.timeout(10000).emit("search-game-players",{query},(e,r)=>{$("searchPlayPlayers").disabled=false;if(e||!r?.ok)return setState(r?.error||"Player search failed.");renderPlayPlayerSearchResults(r.players||[],window.playTogetherParties||[]);});};
/* Delegated controls survive Gaming workspace DOM rearrangement. */
function setGamePartyStatus(message,kind="info"){
 const node=$("gamePartyStatus");
 if(node){node.textContent=message||"";node.dataset.kind=kind;node.classList.toggle("hidden",!message);}
 setState(message||"");
}
document.addEventListener("click",event=>{
 const button=event.target?.closest?.("#newGameParty,#cancelGameParty,#createGameParty");
 if(!button)return;
 event.preventDefault();
 if(button.id==="newGameParty"){
  const panel=$("gamePartyCreatePanel");
  if(!panel)return setGamePartyStatus("Party creator is unavailable. Refresh WorldCall and try again.","error");
  panel.classList.toggle("hidden");
  if(!panel.classList.contains("hidden"))$("gamePartyName")?.focus();
  setGamePartyStatus("");
  return;
 }
 if(button.id==="cancelGameParty"){
  $("gamePartyCreatePanel")?.classList.add("hidden");
  if($("gamePartyName"))$("gamePartyName").value="";
  if($("gamePartyGame"))$("gamePartyGame").value="";
  setGamePartyStatus("");
  return;
 }
 const name=$("gamePartyName")?.value.trim()||"";
 const game=$("gamePartyGame")?.value.trim()||"";
 const platform=$("gamePartyPlatform")?.value||"PC";
 if(name.length<2||game.length<2)return setGamePartyStatus("Enter a party name and game title (at least 2 characters each).","error");
 if(!me)return setGamePartyStatus("Sign in to WorldCall before creating a party.","error");
 if(!socket.connected)return setGamePartyStatus("WorldCall is reconnecting. Wait until it says Online, then try again.","error");
 button.disabled=true;
 button.textContent="Creating…";
 setGamePartyStatus("Contacting the party server…");
 socket.timeout(15000).emit("create-game-party",{name,game,platform},(error,result)=>{
  button.disabled=false;
  button.textContent="Create party";
  if(error||!result?.ok){
   const message=result?.error||(error?"The party server did not respond within 15 seconds. Check your connection and try again.":"Party creation failed. Please try again.");
   setGamePartyStatus(message,"error");
   return;
  }
  $("gamePartyCreatePanel")?.classList.add("hidden");
  if($("gamePartyName"))$("gamePartyName").value="";
  if($("gamePartyGame"))$("gamePartyGame").value="";
  const followup=$("gamePartyCreatedPanel");
  if(followup){
   followup.dataset.partyId=result.party?.id||"";
   followup.dataset.inviteCode=result.party?.inviteCode||"";
   $("gamePartyCreatedCode").textContent=result.party?.inviteCode||"Unavailable";
   followup.classList.remove("hidden");
  }
  setGamePartyStatus("Party created! Now invite your friends or share the code.","success");
  loadPlayTogether();
 });
},true);
 document.addEventListener("click",event=>{
  const target=event.target?.closest?.("#gamePartyInviteFriend,#gamePartyCopyCode,#gamePartyDone");
  if(!target)return;
  event.preventDefault();
  const panel=$("gamePartyCreatedPanel");
  if(!panel)return;
  if(target.id==="gamePartyDone"){panel.classList.add("hidden");return;}
  if(target.id==="gamePartyCopyCode"){
   const code=panel.dataset.inviteCode||"";
   if(!code)return setGamePartyStatus("No invite code is available.","error");
   if(navigator.clipboard?.writeText)navigator.clipboard.writeText(code).then(()=>setGamePartyStatus("Invite code copied: "+code,"success")).catch(()=>setGamePartyStatus("Your invite code is "+code,"success"));
   else setGamePartyStatus("Your invite code is "+code,"success");
   return;
  }
  const number=$("gamePartyFriendId")?.value.trim()||"",partyId=panel.dataset.partyId||"";
  if(!/^\d{8}$/.test(number))return setGamePartyStatus("Enter your friend's 8-digit WorldCall ID.","error");
  target.disabled=true;
  socket.timeout(10000).emit("invite-game-party-member",{partyId,number},(err,res)=>{
   target.disabled=false;
   if(err||!res?.ok)return setGamePartyStatus(res?.error||"Invitation could not be sent.","error");
   $("gamePartyFriendId").value="";
   setGamePartyStatus("Invitation sent successfully!","success");
   loadPlayTogether();
  });
 });
 $("joinGameParty").onclick=()=>{const inviteCode=$("joinGamePartyCode").value.trim().toUpperCase();if(!/^[A-F0-9]{8}$/.test(inviteCode))return setState("Enter the 8-character invite code.");$("joinGameParty").disabled=true;socket.timeout(10000).emit("join-game-party",{inviteCode},(e,r)=>{$("joinGameParty").disabled=false;if(e||!r?.ok)return setState(r?.error||"Could not join party.");$("joinGamePartyCode").value="";loadPlayTogether();setState("You joined "+r.party.name+".");});};
socket.on("play-party-updated",()=>loadPlayTogether());
socket.on("play-party-launch-countdown",data=>{if(data?.partyId){loadPlayTogether();setState("Party countdown started. Get ready to launch your game.");}});
socket.on("play-party-invited",()=>{notifyWorldCallMessage("gaming-party-invite","You received a WorldCall gaming party invitation.");setState("You received a WorldCall gaming party invitation.");loadPlayTogether();});
socket.on("play-party-message",m=>{if(m?.partyId)loadPlayTogether();});
socket.on("play-party-event-updated",m=>{if(m?.partyId)loadPlayTogether();});
socket.on("play-party-poll-updated",m=>{if(m?.partyId)loadPlayTogether();});


/* Categorised workspaces: keep original feature nodes and their handlers,
   but place each tool behind a clear navigation item. */
(function buildCategorisedWorldCall(){
 const app=$("app");
 if(!app||app.dataset.categorised==="true")return;
 const oldSide=app.querySelector(".side-panel");
 const meeting=app.querySelector(".meeting-area");
 const chat=app.querySelector(".chat-panel");
 if(!oldSide||!meeting||!chat)return;
 app.dataset.categorised="true";

 const byId=id=>$(id);
 const pick=(root,selector)=>root.querySelector(selector);
 const el=(tag,cls)=>{const node=document.createElement(tag);if(cls)node.className=cls;return node;};
 const heading=(eyebrow,title,description)=>{const box=el("header","wc-page-heading");const copy=el("div");const cap=el("div","eyebrow");cap.textContent=eyebrow;const h=el("h1");h.textContent=title;const p=el("p");p.textContent=description;copy.append(cap,h,p);box.append(copy);return box;};
 const page=(key,eyebrow,title,description)=>{const box=el("section","wc-category-page");box.dataset.category=key;box.hidden=true;box.append(heading(eyebrow,title,description));return box;};
 const navButton=(label,icon,key)=>{const b=el("button","wc-nav-button");b.type="button";b.dataset.category=key;b.setAttribute("aria-current","false");const i=el("span");i.textContent=icon;const t=document.createTextNode(label);b.append(i,t);return b;};

 const profile=pick(oldSide,".profile-row");
 const idCard=pick(oldSide,".id-card");
 const sideBottom=pick(oldSide,".side-bottom");
 const conversationList=byId("conversationList");
 const spaceHeading=byId("newSpace")?.closest(".side-heading");
 const spaceList=byId("spaceList");
 const spaceCreate=byId("spaceCreatePanel");
 const spaceChannels=byId("spaceChannelList");
 const spaceChannelTools=byId("spaceChannelTools");
 const spaceMemberTools=byId("spaceMemberTools");
 const groupHeading=byId("newGroup")?.closest(".side-heading");
 const groupList=byId("groupList");
 const groupCreate=byId("groupCreatePanel");
 const groupAdd=byId("groupAddPanel");
 const contactsHeading=byId("addContact")?.closest(".side-heading");
 const contactAdd=pick(oldSide,".add-contact-row");
 const contactList=byId("contactList");
 const playRoot=byId("playTogetherPanel");
 const gameHub=pick(meeting,".gaming-hub");

 const meetingTop=pick(meeting,".meeting-top");
 const roomCard=pick(meeting,".room-card");
 const liveTools=byId("liveTools");
 const worldBoard=byId("worldBoard");
 const reactionTray=byId("reactionTray");
 const reactionFeed=byId("reactionFeed");
 const performance=byId("performancePanel");
 const roomSettings=byId("roomPersonalise");
 const featureStrip=pick(meeting,".feature-strip");

 const tabs=el("nav","wc-world-tabs");
 tabs.setAttribute("aria-label","WorldCall workspaces");
 const tabData=[["personal","◉","Personal"],["organisation","▦","Organisation"],["gaming","🎮","Gaming"]];
 tabData.forEach(([key,icon,label])=>{const b=el("button","wc-world-tab");b.type="button";b.dataset.world=key;b.setAttribute("aria-selected",String(key==="personal"));b.innerHTML="<span>"+icon+"</span>"+label;tabs.append(b);});

 /* Cinematic workspace transitions with a user-controlled spoken announcement. */
 const workspaceModeCopy={
  personal:{title:"PERSONAL WINDOW",spoken:"Personal window",subtitle:"Your people. Your conversations. Your space."},
  organisation:{title:"ORGANISATIONAL MODE",spoken:"Organisational mode",subtitle:"Teams. Shared work. One command."},
  gaming:{title:"GAMING MODE ON",spoken:"Gaming mode on",subtitle:"Party up. Enter your gaming world."}
 };
 let workspaceVoiceEnabled=true;
 try{workspaceVoiceEnabled=localStorage.getItem("worldcall_workspace_voice")!=="off";}catch(e){}
 const voiceToggle=el("button","wc-voice-toggle");
 voiceToggle.type="button";
 voiceToggle.setAttribute("aria-pressed",String(workspaceVoiceEnabled));
 voiceToggle.title="Toggle spoken workspace announcements";
 voiceToggle.innerHTML='<span class="wc-voice-icon" aria-hidden="true">◖)))</span><span class="wc-voice-label"></span>';
 const syncVoiceToggle=()=>{
  voiceToggle.setAttribute("aria-pressed",String(workspaceVoiceEnabled));
  voiceToggle.setAttribute("aria-label",workspaceVoiceEnabled?"Turn workspace voice announcements off":"Turn workspace voice announcements on");
  voiceToggle.title=workspaceVoiceEnabled?"Workspace voice announcements are on":"Workspace voice announcements are off";
  voiceToggle.querySelector(".wc-voice-label").textContent=workspaceVoiceEnabled?"VOICE ON":"VOICE OFF";
  voiceToggle.classList.toggle("is-muted",!workspaceVoiceEnabled);
 };
 syncVoiceToggle();
 voiceToggle.addEventListener("click",event=>{
  event.stopPropagation();
  workspaceVoiceEnabled=!workspaceVoiceEnabled;
  try{localStorage.setItem("worldcall_workspace_voice",workspaceVoiceEnabled?"on":"off");}catch(e){}
  if(!workspaceVoiceEnabled&&"speechSynthesis" in window)window.speechSynthesis.cancel();
  syncVoiceToggle();
 });
 tabs.append(voiceToggle);

 /* Lightweight, original Web Audio effects for each workspace. */
 let workspaceSoundEnabled=true;
 try{workspaceSoundEnabled=localStorage.getItem("worldcall_workspace_sound")!=="off";}catch(e){}
 let workspaceAudioContext=null,workspaceMasterGain=null,personalMusicTimer=0,personalMusicIndex=0;
 const soundToggle=el("button","wc-voice-toggle wc-sound-toggle");
 soundToggle.type="button";
 soundToggle.setAttribute("aria-pressed",String(workspaceSoundEnabled));
 soundToggle.innerHTML='<span class="wc-voice-icon" aria-hidden="true">♫</span><span class="wc-voice-label"></span>';
 const syncSoundToggle=()=>{
  soundToggle.setAttribute("aria-pressed",String(workspaceSoundEnabled));
  soundToggle.setAttribute("aria-label",workspaceSoundEnabled?"Turn workspace sound effects off":"Turn workspace sound effects on");
  soundToggle.title=workspaceSoundEnabled?"Workspace sound effects are on":"Workspace sound effects are off";
  soundToggle.querySelector(".wc-voice-label").textContent=workspaceSoundEnabled?"SOUND ON":"SOUND OFF";
  soundToggle.classList.toggle("is-muted",!workspaceSoundEnabled);
 };
 const getWorkspaceAudio=()=>{
  if(!workspaceSoundEnabled)return null;
  if(!workspaceAudioContext){
   const AudioContextClass=window.AudioContext||window.webkitAudioContext;
   if(!AudioContextClass)return null;
   try{
    workspaceAudioContext=new AudioContextClass();
    workspaceMasterGain=workspaceAudioContext.createGain();
    const workspaceCompressor=workspaceAudioContext.createDynamicsCompressor();
    workspaceCompressor.threshold.value=-9;
    workspaceCompressor.knee.value=10;
    workspaceCompressor.ratio.value=7;
    workspaceCompressor.attack.value=.004;
    workspaceCompressor.release.value=.16;
    workspaceMasterGain.gain.value=.88;
    workspaceMasterGain.connect(workspaceCompressor);
    workspaceCompressor.connect(workspaceAudioContext.destination);
   }catch(error){console.warn("Workspace audio is unavailable:",error);return null;}
  }
  if(workspaceAudioContext.state==="suspended")workspaceAudioContext.resume().catch(()=>{});
  if(workspaceMasterGain)workspaceMasterGain.gain.setTargetAtTime(workspaceSoundEnabled ? .88 : 0,workspaceAudioContext.currentTime,.035);
  return workspaceAudioContext;
 };
 const routeWorkspaceSound=node=>node.connect(workspaceMasterGain);
 const playSoftNote=(frequency,startAt,duration=.48,volume=.012)=>{
  const ctx=workspaceAudioContext;if(!ctx||!workspaceMasterGain)return;
  const oscillator=ctx.createOscillator(),envelope=ctx.createGain(),filter=ctx.createBiquadFilter();
  oscillator.type="sine";oscillator.frequency.setValueAtTime(frequency,startAt);
  filter.type="lowpass";filter.frequency.setValueAtTime(1150,startAt);
  envelope.gain.setValueAtTime(.0001,startAt);
  envelope.gain.exponentialRampToValueAtTime(volume,startAt+.055);
  envelope.gain.exponentialRampToValueAtTime(.0001,startAt+duration);
  oscillator.connect(filter);filter.connect(envelope);routeWorkspaceSound(envelope);
  oscillator.start(startAt);oscillator.stop(startAt+duration+.025);
 };
 const stopPersonalMusic=()=>{
  if(personalMusicTimer){window.clearInterval(personalMusicTimer);personalMusicTimer=0;}
 };
 const startPersonalMusic=()=>{
  if(!workspaceSoundEnabled||!getWorkspaceAudio())return;
  stopPersonalMusic();
  const melody=[261.63,329.63,392,329.63,293.66,349.23,440,392,261.63,329.63,392,523.25,440,392,329.63,293.66];
  personalMusicIndex=0;
  const playStep=()=>{
   if(!workspaceSoundEnabled||!workspaceAudioContext||!workspaceMasterGain)return;
   const now=workspaceAudioContext.currentTime,note=melody[personalMusicIndex%melody.length];
   playSoftNote(note,now,.58,.009);
   if(personalMusicIndex%4===0)playSoftNote(note/2,now,.9,.004);
   personalMusicIndex++;
  };
  playStep();
  personalMusicTimer=window.setInterval(playStep,620);
 };
 const playV12ExhaustRev=()=>{
  const ctx=getWorkspaceAudio();if(!ctx||!workspaceMasterGain)return;
  const now=ctx.currentTime,filter=ctx.createBiquadFilter(),body=ctx.createGain();
  filter.type="lowpass";filter.frequency.setValueAtTime(520,now);filter.frequency.exponentialRampToValueAtTime(1750,now+.42);filter.frequency.exponentialRampToValueAtTime(720,now+1.05);filter.frequency.exponentialRampToValueAtTime(390,now+1.72);
  body.gain.setValueAtTime(.0001,now);body.gain.exponentialRampToValueAtTime(.24,now+.11);body.gain.setValueAtTime(.19,now+.48);body.gain.exponentialRampToValueAtTime(.0001,now+1.78);
  filter.connect(body);routeWorkspaceSound(body);
  // Layered harmonic banks create an original, high-rev twelve-cylinder-inspired engine tone.
  [1,2,3,4,5,6].forEach((harmonic,index)=>{
   const engine=ctx.createOscillator(),voiceGain=ctx.createGain();
   engine.type=index%2?"sawtooth":"square";
   const base=43+index*1.8;
   engine.frequency.setValueAtTime(base*harmonic,now);
   engine.frequency.exponentialRampToValueAtTime((base+63)*harmonic,now+.48);
   engine.frequency.exponentialRampToValueAtTime((base+22)*harmonic,now+1.12);
   engine.frequency.exponentialRampToValueAtTime((base+5)*harmonic,now+1.72);
   engine.detune.value=(index%2?1:-1)*(index+1)*3;
   voiceGain.gain.value=[.54,.23,.14,.085,.045,.025][index];
   engine.connect(voiceGain);voiceGain.connect(filter);engine.start(now);engine.stop(now+1.8);
  });
  const exhaust=ctx.createOscillator(),exhaustGain=ctx.createGain(),exhaustFilter=ctx.createBiquadFilter();
  exhaust.type="triangle";exhaust.frequency.setValueAtTime(86,now);exhaust.frequency.exponentialRampToValueAtTime(310,now+.43);exhaust.frequency.exponentialRampToValueAtTime(142,now+1.18);exhaust.frequency.exponentialRampToValueAtTime(74,now+1.72);
  exhaustFilter.type="bandpass";exhaustFilter.frequency.setValueAtTime(210,now);exhaustFilter.frequency.exponentialRampToValueAtTime(620,now+.4);exhaustFilter.frequency.exponentialRampToValueAtTime(170,now+1.7);exhaustFilter.Q.value=.8;
  exhaustGain.gain.setValueAtTime(.0001,now);exhaustGain.gain.exponentialRampToValueAtTime(.34,now+.09);exhaustGain.gain.exponentialRampToValueAtTime(.0001,now+1.76);
  exhaust.connect(exhaustFilter);exhaustFilter.connect(exhaustGain);routeWorkspaceSound(exhaustGain);exhaust.start(now);exhaust.stop(now+1.78);
  const noiseBuffer=ctx.createBuffer(1,Math.ceil(ctx.sampleRate*.7),ctx.sampleRate),noiseData=noiseBuffer.getChannelData(0);
  for(let i=0;i<noiseData.length;i++)noiseData[i]=(Math.random()*2-1)*(1-i/noiseData.length);
  const noise=ctx.createBufferSource(),noiseFilter=ctx.createBiquadFilter(),noiseGain=ctx.createGain();
  noise.buffer=noiseBuffer;noiseFilter.type="lowpass";noiseFilter.frequency.setValueAtTime(560,now);noiseFilter.frequency.exponentialRampToValueAtTime(1450,now+.36);noiseFilter.frequency.exponentialRampToValueAtTime(360,now+.68);
  noiseGain.gain.setValueAtTime(.0001,now);noiseGain.gain.exponentialRampToValueAtTime(.105,now+.12);noiseGain.gain.exponentialRampToValueAtTime(.0001,now+.7);
  noise.connect(noiseFilter);noiseFilter.connect(noiseGain);routeWorkspaceSound(noiseGain);noise.start(now);noise.stop(now+.72);
 };
 const playKeyboardClicks=()=>{
  const ctx=getWorkspaceAudio();if(!ctx||!workspaceMasterGain)return;
  const sampleRate=ctx.sampleRate,noiseBuffer=ctx.createBuffer(1,Math.ceil(sampleRate*.028),sampleRate),data=noiseBuffer.getChannelData(0);
  for(let i=0;i<data.length;i++)data[i]=(Math.random()*2-1)*(1-i/data.length);
  const now=ctx.currentTime,total=14;
  for(let i=0;i<total;i++){
   const at=now+i*(.043+Math.random()*.031);
   const noise=ctx.createBufferSource(),filter=ctx.createBiquadFilter(),envelope=ctx.createGain();
   noise.buffer=noiseBuffer;filter.type="highpass";filter.frequency.setValueAtTime(1350+Math.random()*900,at);filter.Q.value=.7;
   envelope.gain.setValueAtTime(.0001,at);envelope.gain.exponentialRampToValueAtTime(.018+Math.random()*.012,at+.002);envelope.gain.exponentialRampToValueAtTime(.0001,at+.026);
   noise.connect(filter);filter.connect(envelope);routeWorkspaceSound(envelope);noise.start(at);noise.stop(at+.03);
  }
 };
 const playWorkspaceSound=key=>{
  if(!workspaceSoundEnabled||!getWorkspaceAudio())return;
  stopPersonalMusic();
  if(key==="personal")startPersonalMusic();
  else if(key==="gaming")playV12ExhaustRev();
  else if(key==="organisation")playKeyboardClicks();
 };
 syncSoundToggle();
 soundToggle.addEventListener("click",event=>{
  event.stopPropagation();
  workspaceSoundEnabled=!workspaceSoundEnabled;
  try{localStorage.setItem("worldcall_workspace_sound",workspaceSoundEnabled?"on":"off");}catch(e){}
  if(!workspaceSoundEnabled)stopPersonalMusic();
  syncSoundToggle();
  if(workspaceSoundEnabled){
   const activeWorld=app.querySelector(".wc-world-view:not([hidden])")?.dataset.worldView;
   if(activeWorld==="personal")startPersonalMusic();
   else getWorkspaceAudio();
  }else if(workspaceMasterGain&&workspaceAudioContext){
   workspaceMasterGain.gain.setTargetAtTime(0,workspaceAudioContext.currentTime,.035);
  }
 });
 tabs.append(soundToggle);
 const unlockWorkspaceAudio=()=>{
  if(!workspaceSoundEnabled)return;
  const activeWorld=app.querySelector(".wc-world-view:not([hidden])")?.dataset.worldView;
  getWorkspaceAudio();
  if(activeWorld==="personal")startPersonalMusic();
 };
 app.addEventListener("pointerdown",unlockWorkspaceAudio,{once:true,capture:true});
 app.addEventListener("keydown",unlockWorkspaceAudio,{once:true,capture:true});
 document.addEventListener("visibilitychange",()=>{
  if(document.hidden)stopPersonalMusic();
  else if(workspaceSoundEnabled&&app.querySelector(".wc-world-view:not([hidden])")?.dataset.worldView==="personal")startPersonalMusic();
 });

 const transitionOverlay=el("div","wc-mode-transition");
 transitionOverlay.setAttribute("role","status");
 transitionOverlay.setAttribute("aria-live","polite");
 transitionOverlay.setAttribute("aria-atomic","true");
 transitionOverlay.innerHTML='<div class="wc-mode-transition-grid" aria-hidden="true"></div><div class="wc-mode-transition-card"><span class="wc-mode-transition-kicker">WORLDCALL <i>///</i> WORKSPACE SHIFT</span><strong class="wc-mode-transition-title"></strong><span class="wc-mode-transition-subtitle"></span><span class="wc-mode-transition-progress"><i></i></span></div>';
 const transitionTitle=transitionOverlay.querySelector(".wc-mode-transition-title");
 const transitionSubtitle=transitionOverlay.querySelector(".wc-mode-transition-subtitle");
 let workspaceTransitionTimeout=0;
 const playWorkspaceTransition=key=>{
  const copy=workspaceModeCopy[key];
  if(!copy)return;
  transitionOverlay.dataset.mode=key;
  transitionTitle.textContent=copy.title;
  transitionSubtitle.textContent=copy.subtitle;
  window.clearTimeout(workspaceTransitionTimeout);
  transitionOverlay.classList.remove("is-active");
  void transitionOverlay.offsetWidth;
  transitionOverlay.classList.add("is-active");
  workspaceTransitionTimeout=window.setTimeout(()=>transitionOverlay.classList.remove("is-active"),1050);
  if(workspaceVoiceEnabled&&"speechSynthesis" in window&&typeof SpeechSynthesisUtterance==="function"){
   try{
    window.speechSynthesis.cancel();
    const announcement=new SpeechSynthesisUtterance(copy.spoken);
    announcement.lang="en-US";
    announcement.rate=key==="gaming" ? .62 : (key==="personal" ? .80 : .88);
    announcement.pitch=key==="gaming" ? .62 : 0.78;
    announcement.volume=1;
    const availableVoices=window.speechSynthesis.getVoices();
    const preferredVoice=availableVoices.find(voice=>/^en(-|_)/i.test(voice.lang)&&/Google UK English Female|Microsoft Aria|Microsoft Jenny|Samantha|Daniel/i.test(voice.name))
     ||availableVoices.find(voice=>/^en(-|_)/i.test(voice.lang));
    if(preferredVoice)announcement.voice=preferredVoice;
    window.speechSynthesis.speak(announcement);
   }catch(error){console.warn("Workspace voice announcement unavailable:",error);}
  }
 };

 const personal=el("section","wc-world-view");personal.dataset.worldView="personal";
 const organisation=el("section","wc-world-view organisation-view");organisation.dataset.worldView="organisation";organisation.hidden=true;
 organisation.innerHTML='<div class="organisation-card"><div class="organisation-symbol">▦</div><div class="eyebrow">WORLDCALL FOR TEAMS</div><h1>Bring your team together.</h1><p>Create a shared Space for your team, organise channels, invite members and manage roles. Team Spaces use your existing WorldCall account.</p><div class="wc-org-actions"><button id="wcOpenTeamSpaces" type="button" class="primary">Open Team Spaces ↗</button><button id="wcCreateTeamSpace" type="button" class="secondary">＋ Create a Team Space</button></div><small class="wc-org-note">Team collaboration is powered by WorldCall Spaces. Dedicated organisation billing and managed company accounts are not enabled yet.</small></div>';
 organisation.querySelector("#wcOpenTeamSpaces")?.addEventListener("click",()=>{tabs.querySelector('[data-world="personal"]')?.click();menu.querySelector('[data-category="spaces"]')?.click();});
 organisation.querySelector("#wcCreateTeamSpace")?.addEventListener("click",()=>{tabs.querySelector('[data-world="personal"]')?.click();menu.querySelector('[data-category="spaces"]')?.click();byId("newSpace")?.click();});
 const gaming=el("section","wc-world-view gaming-world");gaming.dataset.worldView="gaming";gaming.hidden=true;

 const personalLayout=el("div","wc-personal-layout");
 const sideNav=oldSide;sideNav.classList.add("wc-side-navigation");
 const menu=el("nav","wc-nav-menu");menu.setAttribute("aria-label","Personal features");
 const menuCap=el("div","wc-nav-caption");menuCap.textContent="PERSONAL";menu.append(menuCap);
 const content=el("div","wc-content-area");
 const meetings=page("meetings","YOUR PERSONAL MEETING SPACE","Meetings","Start or manage a call, and open your shared meeting tools.");
 const messages=page("messages","PRIVATE MESSAGES","Messages","Your personal conversations, group chats and replies.");
 const contacts=page("contacts","YOUR PEOPLE","Contacts","People you have saved in WorldCall.");
 const groups=page("groups","GROUP CONVERSATIONS","Group chats","Create a group or manage your existing group conversations.");
 const spaces=page("spaces","YOUR COMMUNITIES","Spaces","Channels, members and community invitations.");
 const toolsPage=page("tools","MEETING CONTROL CENTRE","Meeting tools","Connection diagnostics, room preferences and meeting utilities.");
 const aiPage=page("ai","WORLDCALL AI","AI Companion","A dedicated place for your AI assistant.");
 const profilePage=page("profile","YOUR ACCOUNT","Profile & appearance","Update your profile photo, username, display name and WorldCall theme.");
  const productivityPage=page("productivity","YOUR PERSONAL WORKSPACE","Productivity","Tasks, notes and upcoming events. Your items are private to your account.");
  const productivityRoot=el("div","wc-productivity-root");productivityRoot.id="wcProductivityRoot";productivityPage.append(productivityRoot);
 const profileForm=byId("profileSettingsForm");if(profileForm)profilePage.append(profileForm);
 const categories=[meetings,messages,contacts,groups,spaces,toolsPage,aiPage,profilePage,productivityPage];
 const navItems=[["Meetings","◉","meetings"],["Messages","✉","messages"],["Contacts","♡","contacts"],["Group chats","▤","groups"],["Spaces","◇","spaces"],["Meeting tools","⌘","tools"],["AI Companion","✧","ai"],["My profile","♙","profile"],["Productivity","▣","productivity"]];
 navItems.forEach(([label,icon,key])=>menu.append(navButton(label,icon,key)));
 
 const messageLayout=el("div","wc-messages-layout");
 const conversationRail=el("aside","wc-conversation-rail");
 const conversationCaption=el("small");conversationCaption.textContent="YOUR CONVERSATIONS";
 if(conversationList)conversationRail.append(conversationCaption,conversationList);
 messageLayout.append(conversationRail,chat);

 const contactsWrap=el("div");if(contactsHeading)contactsWrap.append(contactsHeading);if(contactAdd)contactsWrap.append(contactAdd);if(contactList)contactsWrap.append(contactList);
 const groupsWrap=el("div");if(groupHeading)groupsWrap.append(groupHeading);if(groupList)groupsWrap.append(groupList);if(groupCreate)groupsWrap.append(groupCreate);if(groupAdd)groupsWrap.append(groupAdd);
 const spacesWrap=el("div");if(spaceHeading)spacesWrap.append(spaceHeading);if(spaceList)spacesWrap.append(spaceList);if(spaceCreate)spacesWrap.append(spaceCreate);if(spaceChannels)spacesWrap.append(spaceChannels);if(spaceChannelTools)spacesWrap.append(spaceChannelTools);if(spaceMemberTools)spacesWrap.append(spaceMemberTools);

 const meetingStack=el("div","meeting-area");
 [meetingTop,roomCard,liveTools,worldBoard,reactionTray,reactionFeed].filter(Boolean).forEach(n=>meetingStack.append(n));
 meetings.append(meetingStack);
 messages.append(messageLayout);
 contacts.append(contactsWrap);
 groups.append(groupsWrap);
 spaces.append(spacesWrap);
 [performance,roomSettings,featureStrip].filter(Boolean).forEach(n=>toolsPage.append(n));
 const aiCard=el("article","wc-ai-card");
 aiCard.innerHTML='<div class="wc-ai-mark">✧</div><div class="eyebrow">AI CHAT EXPERIENCE</div><h2>Your AI Companion belongs here.</h2><p>This area is reserved for a real AI chat assistant. The current WorldCall server does not yet have an AI provider connected, so it will not pretend to answer as ChatGPT or send your messages to an unconfigured service.</p><p>Once an AI provider is securely connected on the server, this page can become a proper chat with conversation history and privacy controls.</p><span class="wc-ai-status">AI CONNECTION NOT CONFIGURED</span>';
 aiPage.append(aiCard);
 categories.forEach(c=>content.append(c));
 personalLayout.append(sideNav,content);
 personal.append(personalLayout);

 /* Replace the crowded original sidebar with a short profile + categories. */
 sideNav.replaceChildren();
 if(profile)sideNav.append(profile);
 if(idCard)sideNav.append(idCard);
 sideNav.append(menu);
 if(sideBottom)sideNav.append(sideBottom);
 const aiMini=pick(sideBottom||sideNav,".ai-mini");
 const aiMiniText=aiMini?.querySelector("small");if(aiMiniText)aiMiniText.textContent="Open AI Companion";
 
 const gameHeading=el("header","gaming-world-heading");
 gameHeading.innerHTML='<div><div class="eyebrow">WORLDCALL PLAYTOGETHER</div><h1>Enter your gaming world.</h1><p>Find teammates, build your party and plan your next session.</p></div><span class="gaming-world-status"><i></i> YOUR LOBBY</span>';
 const gameLayout=el("div","wc-game-layout");
 const gameNav=el("nav","wc-game-navigation");gameNav.setAttribute("aria-label","Gaming categories");
 const gameCap=el("div","wc-nav-caption");gameCap.textContent="GAMING";gameNav.append(gameCap);
 const gameContent=el("div","wc-game-content");
 const gamePage=(key,title,description)=>{const node=el("section","wc-game-page");node.dataset.gameCategory=key;node.hidden=true;const h=heading("PLAYTOGETHER",title,description);node.append(h);return node;};
 const gameProfile=gamePage("profile","Gaming profile","Set up the identity other players can discover when you opt in.");
 const gameDiscover=gamePage("discover","Find players","Search gamer tags and games shared by discoverable players.");
 const gameInvites=gamePage("invites","Invitations","Review and respond to your party invitations.");
 const gameParties=gamePage("parties","Your parties","Party chat, scheduled sessions, polls and player invites live here.");
 const gameLibrary=gamePage("library","Game library","Browse games and open their official pages. Launching a game still happens on your own device.");
 const gameOverview=gamePage("overview","Command center","Your gaming lobby, party activity and quick actions.");
 const gameVoice=gamePage("voice","Voice & stream","Use WorldCall voice, video, screen sharing and meeting tools while you play.");
 const gameTimer=gamePage("timer","Gaming timer","Set a focus block, practice session or break timer.");
 const gameFx=gamePage("fx","VULCAN FX LAB","Choose a live ambient visual style for your gaming workspace.");
 const gameChats=gamePage("chats","Personal chats","Your same WorldCall inbox, friends, chat history and nickname settings—available while Gaming is open.");
 [["Command center","⌂","overview"],["Voice & stream","◉","voice"],["Personal chats","✉","chats"],["Gaming timer","◷","timer"],["VULCAN FX","✧","fx"],["Gaming profile","♙","profile"],["Find players","⌕","discover"],["Invitations","✉","invites"],["Parties & sessions","◈","parties"],["Game library","▦","library"]].forEach(([label,icon,key])=>gameNav.append(navButton(label,icon,key)));

 if(playRoot){
  const profileNode=pick(playRoot,".play-profile");
  const discoverNode=pick(playRoot,".play-player-search");
  const inviteHeading=[...playRoot.children].find(n=>n.classList?.contains("play-section-heading")&&n.textContent.toUpperCase().includes("INVITATIONS"));
  const inviteList=byId("playPartyInvitations");
  const partiesHeading=[...playRoot.children].find(n=>n.classList?.contains("play-section-heading")&&n.textContent.toUpperCase().includes("YOUR PARTIES"));
  const partyList=byId("playPartyList");
  const partyCreate=byId("gamePartyCreatePanel");
  const joinRow=pick(playRoot,".play-join-row");
  const joinHint=[...playRoot.children].find(n=>n.classList?.contains("play-hint"));
  if(profileNode)gameProfile.append(profileNode);
  if(discoverNode)gameDiscover.append(discoverNode);
  if(inviteHeading)gameInvites.append(inviteHeading);
  if(inviteList)gameInvites.append(inviteList);
  if(partiesHeading)gameParties.append(partiesHeading);
  if(partyList)gameParties.append(partyList);
  if(partyCreate)gameParties.append(partyCreate);
  if(joinRow)gameParties.append(joinRow);
  if(joinHint)gameParties.append(joinHint);
  playRoot.replaceChildren();
  playRoot.append(gameProfile,gameDiscover,gameInvites,gameParties);
 }
 if(gameHub)gameLibrary.append(gameHub);
 [gameOverview,gameVoice,gameChats,gameTimer,gameFx,gameProfile,gameDiscover,gameInvites,gameParties,gameLibrary].forEach(p=>gameContent.append(p));
 gameLayout.append(gameNav,gameContent);
 const gameInner=el("div","gaming-world-inner");
 gameInner.append(gameHeading,gameLayout);
 gaming.append(gameInner);

 app.replaceChildren(tabs,personal,organisation,gaming);
 document.querySelector(".wc-mode-transition")?.remove();
 document.body.append(transitionOverlay);

 function setPersonalCategory(key){
  if(peer&&(meetingLockedWorkspace!=="personal"||key!==meetingLockedCategory)){setState("Your meeting is active. End it before opening another section.");return;}
  if(key==="profile"&&me&&profileEditorLoadedFor!==String(me.number)){
   $("profileDisplayName").value=me.name||"";
   $("profileUsername").value=(me.username||("player_"+me.number)).toLowerCase();
   $("profileTheme").value=me.theme||"aurora";
   pendingAvatarData=me.avatarData||null;
   profileEditorLoadedFor=String(me.number);
   renderProfileAvatar();
  }
  if(key==="messages"&&messageLayout.parentElement!==messages)messages.append(messageLayout);
  categories.forEach(node=>node.hidden=node.dataset.category!==key);
  menu.querySelectorAll("[data-category]").forEach(button=>button.setAttribute("aria-current",String(button.dataset.category===key)?"page":"false"));
  try{localStorage.setItem("worldcall_personal_category",key);}catch(e){}
 }
 function setGameCategory(key){
  if(peer&&(meetingLockedWorkspace!=="gaming"||key!==meetingLockedCategory)){setState("Your meeting is active. End it before opening another section.");return;}
  if(key==="chats")gameChats.append(messageLayout);
  else if(messageLayout.parentElement!==messages)messages.append(messageLayout);
  gameContent.querySelectorAll(".wc-game-page").forEach(node=>node.hidden=node.dataset.gameCategory!==key);
  gameNav.querySelectorAll("[data-category]").forEach(button=>button.setAttribute("aria-current",String(button.dataset.category===key)?"page":"false"));
  try{localStorage.setItem("worldcall_gaming_category_v2",key);}catch(e){}
 }
 function setWorld(key,withTransition=true){
  if(peer&&meetingLockedWorkspace&&key!==meetingLockedWorkspace){setState("You are in a meeting. End the meeting before switching workspaces.");return;}
  const currentWorld=app.querySelector(".wc-world-view:not([hidden])")?.dataset.worldView;
  if(currentWorld!==key&&withTransition){
    playWorkspaceTransition(key);
    playWorkspaceSound(key);
   }
  if(key==="personal"&&messageLayout.parentElement!==messages)messages.append(messageLayout);
  const currentGamePage=gameContent.querySelector(".wc-game-page:not([hidden])")?.dataset.gameCategory;
  if(key==="gaming"&&currentGamePage==="chats"&&messageLayout.parentElement!==gameChats)gameChats.append(messageLayout);
  [personal,organisation,gaming].forEach(node=>node.hidden=node.dataset.worldView!==key);
  const activeView=[personal,organisation,gaming].find(node=>node.dataset.worldView===key);
  if(currentWorld!==key&&activeView){
   activeView.classList.remove("wc-view-enter");
   void activeView.offsetWidth;
   activeView.classList.add("wc-view-enter");
  }
  tabs.querySelectorAll("[data-world]").forEach(button=>button.setAttribute("aria-selected",String(button.dataset.world===key)));
  try{localStorage.setItem("worldcall_active_workspace",key);}catch(e){}
  if(key==="gaming"&&me&&typeof loadPlayTogether==="function")loadPlayTogether();
 }
 menu.addEventListener("click",event=>{const button=event.target.closest("[data-category]");if(button)setPersonalCategory(button.dataset.category);});
 gameNav.addEventListener("click",event=>{const button=event.target.closest("[data-category]");if(button)setGameCategory(button.dataset.category);});
 tabs.addEventListener("click",event=>{const button=event.target.closest("[data-world]");if(button)setWorld(button.dataset.world);});

 /* Selecting a person or group jumps straight to the message workspace. */
 document.addEventListener("click",event=>{
  const conversation=event.target.closest("#conversationList .conversation-item");
  if(conversation&&!gaming.hidden){setGameCategory("chats");return;}
  if(event.target.closest("#conversationList .conversation-item,#groupList .conversation-item,#contactList .contact-item"))setWorld("personal"),setPersonalCategory("messages");
 },true);

 let firstCategory="meetings",firstGameCategory="overview",firstWorld="personal";
 try{const a=localStorage.getItem("worldcall_personal_category");if(navItems.some(item=>item[2]===a))firstCategory=a;const b=localStorage.getItem("worldcall_gaming_category_v2");if(["overview","voice","chats","timer","fx","profile","discover","invites","parties","library"].includes(b))firstGameCategory=b;const w=localStorage.getItem("worldcall_active_workspace");if(["personal","organisation","gaming"].includes(w))firstWorld=w;}catch(e){}
 setPersonalCategory(firstCategory);
 setGameCategory(firstGameCategory);
 setWorld(firstWorld,false);
})();


/* Gaming Command Center: shared call deck, focus timer, game catalogue and VULCAN FX. */
(function upgradeGamingCommandCenter(){
 const app=document.getElementById("app");
 if(!app||app.dataset.gamingCommandCenter==="true")return;
 const gameContent=app.querySelector(".wc-game-content");
 const gameNav=app.querySelector(".wc-game-navigation");
 const personalMeetings=app.querySelector('.wc-category-page[data-category="meetings"]');
 const meetingStack=personalMeetings?.querySelector(".meeting-area");
 if(!gameContent||!gameNav||!personalMeetings||!meetingStack)return;
 app.dataset.gamingCommandCenter="true";

 const byId=id=>document.getElementById(id);
 const make=(tag,cls,txt)=>{const n=document.createElement(tag);if(cls)n.className=cls;if(txt!==undefined)n.textContent=txt;return n;};
 const addGamePage=(key,title,description)=>{
  const page=make("section","wc-game-page");page.dataset.gameCategory=key;page.hidden=true;
  const head=make("header","wc-page-heading");
  const cap=make("div","eyebrow","GAMING COMMAND CENTER");
  const titleNode=make("h1","",title);
  const copy=make("p","",description);
  const inner=make("div");inner.append(cap,titleNode,copy);head.append(inner);page.append(head);gameContent.append(page);return page;
 };
 const addNav=(label,icon,key)=>{
  const b=make("button","wc-nav-button");b.type="button";b.dataset.category=key;b.setAttribute("aria-current","false");
  b.append(make("span","",icon),document.createTextNode(label));gameNav.append(b);return b;
 };
 const overview=gameContent.querySelector('.wc-game-page[data-game-category="overview"]');
 const voice=gameContent.querySelector('.wc-game-page[data-game-category="voice"]');
 const timer=gameContent.querySelector('.wc-game-page[data-game-category="timer"]');
 const fx=gameContent.querySelector('.wc-game-page[data-game-category="fx"]');
 if(!overview||!voice||!timer||!fx)return;

 /* Place one real WebRTC meeting deck in either Personal > Meetings or Gaming > Voice & Stream. */
 const voiceNote=make("div","wc-voice-note","WORLDCall voice & stream uses the existing one-to-one calling system. Enter a friend’s WorldCall ID to connect. Party-wide group voice rooms are not available yet.");
 voice.insertBefore(voiceNote,voice.firstChild);
 /* Personal meetings are kept focused; Gaming has its own dedicated voice deck. */
 const syncCallDeck=()=>{
  const activeWorld=app.querySelector(".wc-world-view:not([hidden])")?.dataset.worldView;
  const activePersonal=app.querySelector(".wc-category-page:not([hidden])")?.dataset.category;
  const activeGame=gameContent.querySelector(".wc-game-page:not([hidden])")?.dataset.gameCategory;
  const host=activeWorld==="gaming"&&activeGame==="voice"?voice:(activeWorld==="personal"&&activePersonal==="meetings"?personalMeetings:null);
  if(host&&meetingStack.parentElement!==host)host.append(meetingStack);
 };
 app.addEventListener("click",event=>{
  if(event.target.closest(".wc-world-tab,.wc-nav-menu [data-category],.wc-game-navigation [data-category]"))syncCallDeck();
 });


 /* Gaming overview: live stats from the real PlayTogether payload. */
 overview.innerHTML='<div class="wc-command-hero"><div class="wc-command-kicker">WORLDCALL / PLAYTOGETHER / ONLINE</div><h2>Queue up.<br><span>Own the moment.</span></h2><p>Your gaming HQ for parties, voice, sessions, player discovery and game nights.</p><div class="wc-command-actions"><button class="wc-action-button" data-go-game="voice">◉ Open voice deck</button><button class="wc-action-button wc-action-secondary" data-go-game="parties">＋ Open party hub</button><button class="wc-action-button wc-action-secondary" data-go-game="library">▦ Explore games</button></div><div class="wc-command-orbit"><i></i><b>WC</b><span></span></div></div><div class="wc-stat-grid"><article><small>ACTIVE PARTIES</small><strong id="wcStatParties">0</strong><span>Your current lobbies</span></article><article><small>INVITATIONS</small><strong id="wcStatInvites">0</strong><span>Waiting for your response</span></article><article><small>UPCOMING SESSIONS</small><strong id="wcStatSessions">0</strong><span>Scheduled party events</span></article><article><small>CONNECTION</small><strong id="wcStatConnection">—</strong><span>WorldCall connection status</span></article></div><div class="wc-overview-columns"><section class="wc-overview-panel"><div class="wc-overview-panel-head"><div><small>QUICK ACCESS</small><h3>Pick your next move</h3></div><span>01 / 05</span></div><div class="wc-quick-grid"><button data-go-game="discover"><b>⌕</b><strong>Find players</strong><small>Meet opt-in players</small></button><button data-go-game="timer"><b>◷</b><strong>Gaming timer</strong><small>Focus your session</small></button><button data-go-game="fx"><b>✧</b><strong>VULCAN FX</strong><small>Set the atmosphere</small></button><button data-go-game="invites"><b>✉</b><strong>Invitations</strong><small>Check party invites</small></button></div></section><section class="wc-overview-panel wc-featured-panel"><div class="wc-overview-panel-head"><div><small>PARTY STATUS</small><h3>Your lobby at a glance</h3></div><span>LIVE</span></div><p id="wcPartySummary">Your party activity will appear here when your gaming data loads.</p><button class="wc-text-action" data-go-game="parties">Open parties & sessions ↗</button></section></div>';
 const gameTab=(key)=>gameNav.querySelector(`.wc-nav-button[data-category="${key}"]`);
 const routeGame=(key)=>{const target=gameTab(key);if(target&&!target.disabled)target.click();};
 overview.addEventListener("click",event=>{const button=event.target.closest("[data-go-game]");if(button)routeGame(button.dataset.goGame);});
 window.wcRefreshGamingOverview=()=>{
  const parties=Array.isArray(window.playTogetherParties)?window.playTogetherParties:[];
  const invites=Number(byId("playInviteCount")?.textContent||0);
  const sessions=parties.reduce((sum,p)=>sum+(p.events||[]).filter(ev=>new Date(ev.startsAt).getTime()>Date.now()).length,0);
  const set=(id,value)=>{if(byId(id))byId(id).textContent=String(value);};
  set("wcStatParties",parties.length);set("wcStatInvites",invites);set("wcStatSessions",sessions);
  set("wcStatConnection",byId("net")?.textContent||"Offline");
  const summary=byId("wcPartySummary");
  if(summary)summary.textContent=parties.length?("You’re in "+parties.length+" active "+(parties.length===1?"party":"parties")+". "+sessions+" upcoming session"+(sessions===1?"":"s")+" on the calendar."):"No active parties yet. Create one, invite friends and plan a session.";
 };
 window.wcRefreshGamingOverview();

 /* Voice deck is the existing call card, moved between workspaces as needed. */
 voice.append(meetingStack);
 
 /* Focus timer: local to this browser tab, with pause/resume and reset. */
 timer.innerHTML+='<div class="wc-timer-shell"><div class="wc-timer-label">SESSION CLOCK</div><div class="wc-timer-face" id="wcTimerFace">25:00</div><div class="wc-timer-track"><span id="wcTimerProgress"></span></div><div class="wc-timer-status" id="wcTimerStatus">Ready when you are. Choose a session length.</div><div class="wc-timer-presets"><button type="button" data-minutes="15">15 MIN</button><button type="button" data-minutes="25" class="active">25 MIN</button><button type="button" data-minutes="45">45 MIN</button><button type="button" data-minutes="60">60 MIN</button></div><div class="wc-timer-custom"><label for="wcTimerCustom">CUSTOM MINUTES</label><input id="wcTimerCustom" type="number" min="1" max="180" value="25" inputmode="numeric"><button id="wcTimerSet" class="wc-action-button wc-action-secondary">Set time</button></div><div class="wc-timer-controls"><button id="wcTimerToggle" class="wc-action-button">▶ Start session</button><button id="wcTimerReset" class="wc-action-button wc-action-secondary">↻ Reset</button></div><p class="wc-timer-footnote">A simple session timer for practice, building, racing or taking a screen break. It runs locally and does not track your activity.</p></div>';
 let timerDuration=25*60,timerRemaining=25*60,timerEndAt=0,timerInterval=null,timerRunning=false;
 const formatTime=n=>String(Math.floor(n/60)).padStart(2,"0")+":"+String(n%60).padStart(2,"0");
 const renderTimer=()=>{
  if(byId("wcTimerFace"))byId("wcTimerFace").textContent=formatTime(timerRemaining);
  const percent=timerDuration?Math.max(0,Math.min(100,(1-timerRemaining/timerDuration)*100)):0;
  if(byId("wcTimerProgress"))byId("wcTimerProgress").style.width=percent+"%";
  if(byId("wcTimerToggle"))byId("wcTimerToggle").textContent=timerRunning?"Ⅱ Pause session":"▶ Start session";
 };
 const stopTimer=()=>{if(timerInterval)clearInterval(timerInterval);timerInterval=null;timerRunning=false;};
 const tickTimer=()=>{
  timerRemaining=Math.max(0,Math.ceil((timerEndAt-Date.now())/1000));renderTimer();
  if(timerRemaining<=0){stopTimer();byId("wcTimerStatus").textContent="Session complete. Take a short break before the next round.";renderTimer();}
 };
 const setTimer=(minutes)=>{
  stopTimer();timerDuration=Math.max(60,Math.min(180,minutes)*60);timerRemaining=timerDuration;
  byId("wcTimerStatus").textContent="Ready. "+minutes+" minutes on the clock.";
  byId("wcTimerCustom").value=String(minutes);
  timer.querySelectorAll("[data-minutes]").forEach(b=>b.classList.toggle("active",Number(b.dataset.minutes)===minutes));
  renderTimer();
 };
 timer.querySelectorAll("[data-minutes]").forEach(button=>button.addEventListener("click",()=>setTimer(Number(button.dataset.minutes))));
 byId("wcTimerSet").addEventListener("click",()=>{const value=Number(byId("wcTimerCustom").value);if(!Number.isInteger(value)||value<1||value>180){byId("wcTimerStatus").textContent="Choose a whole number from 1 to 180 minutes.";return;}setTimer(value);});
 byId("wcTimerToggle").addEventListener("click",()=>{
  if(timerRunning){timerRemaining=Math.max(0,Math.ceil((timerEndAt-Date.now())/1000));stopTimer();byId("wcTimerStatus").textContent="Paused. Your remaining time is saved until you reset or leave this tab.";renderTimer();return;}
  if(timerRemaining<=0)timerRemaining=timerDuration;
  timerRunning=true;timerEndAt=Date.now()+timerRemaining*1000;byId("wcTimerStatus").textContent="Session running. Keep your focus.";timerInterval=setInterval(tickTimer,250);renderTimer();
 });
 byId("wcTimerReset").addEventListener("click",()=>{stopTimer();timerRemaining=timerDuration;byId("wcTimerStatus").textContent="Timer reset.";renderTimer();});
 renderTimer();

 /* VULCAN FX LAB: local Canvas atmosphere presets, not a connected AI/Vulkan renderer. */
 fx.innerHTML+='<div class="wc-fx-shell"><div class="wc-fx-stage"><canvas id="wcFxCanvas" aria-label="Animated ambient gaming visualizer"></canvas><div class="wc-fx-overlay"><span>WORLDCALL FX CORE</span><b id="wcFxModeLabel">VULCAN PLASMA</b><small>LOCAL REAL-TIME VISUALIZER</small></div></div><div class="wc-fx-controls"><label>VISUAL PRESET<select id="wcFxPreset"><option value="vulcan">VULCAN PLASMA</option><option value="nebula">NEBULA DRIFT</option><option value="aurora">AURORA FLOW</option><option value="grid">CYBER GRID</option></select></label><label>INTENSITY <input id="wcFxIntensity" type="range" min="1" max="3" value="2"></label><button type="button" id="wcFxToggle" class="wc-action-button">FX: ON</button></div><p class="wc-fx-note">These are browser-rendered ambient effects with an AI-inspired gaming HUD. They do not connect to an AI model or use a Vulkan graphics pipeline.</p></div>';
 const canvas=byId("wcFxCanvas"),ctx=canvas.getContext("2d");
 const preset=byId("wcFxPreset"),intensity=byId("wcFxIntensity");
 const palettes={vulcan:["#ff7548","#ffce66","#9a4dff"],nebula:["#9c6dff","#50b7ff","#f07bbd"],aurora:["#4be0bf","#6a91ff","#b38cff"],grid:["#32e9d0","#8c77ff","#e56eff"]};
 let fxMode="vulcan",fxOn=true,frame=0,raf=0,particles=[],lastWidth=0,lastHeight=0;
 const reduceMotion=window.matchMedia?.("(prefers-reduced-motion: reduce)")?.matches===true;
 const makeParticles=()=>{
  const amount=Number(intensity.value)*38;
  particles=Array.from({length:amount},()=>({x:Math.random(),y:Math.random(),r:.6+Math.random()*2.1,speed:.00025+Math.random()*.00065,phase:Math.random()*6.28,tail:4+Math.random()*22}));
 };
 const sizeCanvas=()=>{
  const rect=canvas.getBoundingClientRect(),dpr=Math.min(window.devicePixelRatio||1,1.6);
  const w=Math.max(1,Math.floor(rect.width*dpr)),h=Math.max(1,Math.floor(rect.height*dpr));
  if(w!==lastWidth||h!==lastHeight){lastWidth=w;lastHeight=h;canvas.width=w;canvas.height=h;ctx.setTransform(dpr,0,0,dpr,0,0);makeParticles();}
  return {w:rect.width,h:rect.height};
 };
 let drawFx=()=>{
  if(!fxOn)return;
  const {w,h}=sizeCanvas(),colors=palettes[fxMode]||palettes.vulcan;
  ctx.clearRect(0,0,w,h);
  const bg=ctx.createLinearGradient(0,0,w,h);bg.addColorStop(0,"#080b16");bg.addColorStop(.55,"#111127");bg.addColorStop(1,"#06151b");ctx.fillStyle=bg;ctx.fillRect(0,0,w,h);
  const glow=ctx.createRadialGradient(w*.52,h*.48,5,w*.52,h*.48,Math.max(w,h)*.7);glow.addColorStop(0,colors[2]+"36");glow.addColorStop(1,"#05081200");ctx.fillStyle=glow;ctx.fillRect(0,0,w,h);
  frame+=1;
  if(fxMode==="grid"){
   ctx.strokeStyle=colors[0]+"55";ctx.lineWidth=1;const horizon=h*.48;
   for(let i=0;i<13;i++){const y=horizon+Math.pow(i/12,1.65)*h*.52;ctx.beginPath();ctx.moveTo(0,y);ctx.lineTo(w,y);ctx.stroke();}
   for(let i=-10;i<=10;i++){ctx.beginPath();ctx.moveTo(w*.5+i*2,horizon);ctx.lineTo(w*.5+i*w*.09,h);ctx.stroke();}
  }else if(fxMode==="aurora"){
   for(let band=0;band<4;band++){ctx.beginPath();for(let x=0;x<=w;x+=8){const y=h*.35+band*21+Math.sin(x*.009+frame*.008+band)*20+Math.sin(x*.017-frame*.004)*8;if(x===0)ctx.moveTo(x,y);else ctx.lineTo(x,y);}ctx.strokeStyle=colors[band%3]+"65";ctx.lineWidth=12;ctx.shadowBlur=22;ctx.shadowColor=colors[band%3];ctx.stroke();}ctx.shadowBlur=0;
  }
  ctx.globalCompositeOperation="lighter";
  particles.forEach(p=>{
   p.y-=p.speed*(fxMode==="vulcan"?1.9:1);
   p.x+=Math.sin(frame*.009+p.phase)*.0008;
   if(p.y<-.04){p.y=1.04;p.x=Math.random();}
   if(p.x<0)p.x=1;if(p.x>1)p.x=0;
   const x=p.x*w,y=p.y*h;
   const color=colors[Math.floor((p.phase+frame*.002)%3)];
   ctx.beginPath();ctx.fillStyle=color;ctx.shadowColor=color;ctx.shadowBlur=fxMode==="vulcan"?13:8;ctx.arc(x,y,p.r*(Number(intensity.value)*.65),0,Math.PI*2);ctx.fill();
   if(fxMode==="vulcan"){ctx.beginPath();ctx.strokeStyle=color+"75";ctx.lineWidth=1;ctx.moveTo(x,y);ctx.lineTo(x-p.tail*.18,y+p.tail);ctx.stroke();}
  });
  ctx.globalCompositeOperation="source-over";ctx.shadowBlur=0;
  if(!reduceMotion&&fxOn&&app.querySelector('.wc-world-view[data-world-view="gaming"]:not([hidden])')&&fx.hidden===false)raf=requestAnimationFrame(drawFx);
 };
 const startFx=()=>{cancelAnimationFrame(raf);if(fxOn){sizeCanvas();drawFx();}};
 const stopFx=()=>{cancelAnimationFrame(raf);raf=0;};
 const updateFx=()=>{fxMode=preset.value;byId("wcFxModeLabel").textContent=preset.options[preset.selectedIndex].text;makeParticles();startFx();};
 preset.addEventListener("change",updateFx);
 intensity.addEventListener("input",()=>{makeParticles();});
 byId("wcFxToggle").addEventListener("click",()=>{fxOn=!fxOn;byId("wcFxToggle").textContent=fxOn?"FX: ON":"FX: OFF";if(fxOn)startFx();else{stopFx();ctx.clearRect(0,0,canvas.width,canvas.height);}});
 window.addEventListener("resize",()=>{if(fxOn)startFx();});
 const refreshFxVisibility=()=>{
  const active=app.querySelector('.wc-world-view[data-world-view="gaming"]:not([hidden])')&&fx.hidden===false;
  if(active&&fxOn)startFx();else stopFx();
 };
 app.addEventListener("click",event=>{
  if(event.target.closest(".wc-world-tab,.wc-game-navigation [data-category]"))requestAnimationFrame(refreshFxVisibility);
 });
 document.addEventListener("visibilitychange",()=>{if(document.hidden)stopFx();else refreshFxVisibility();});
 if(reduceMotion){drawFx=()=>{if(!fxOn)return;const {w,h}=sizeCanvas();ctx.fillStyle="#0b1020";ctx.fillRect(0,0,w,h);};}
 refreshFxVisibility();

 /* Existing game links stay; add a wider selection of non-combat games and filters. */
 const library=gameContent.querySelector('.wc-game-page[data-game-category="library"]');
 const hub=library?.querySelector(".gaming-hub");
 const grid=hub?.querySelector(".game-grid");
 if(grid){
  const filterBar=make("div","wc-game-filters");
  const search=make("input","wc-game-search");search.type="search";search.id="wcGameSearch";search.placeholder="Search the game shelf…";search.setAttribute("aria-label","Search games");
  const filters=make("div","wc-game-filter-buttons");
  [["All","all"],["Sandbox","sandbox"],["Racing","racing"],["Party","party"],["Sports","sports"],["Puzzle","puzzle"]].forEach(([label,value],index)=>{const b=make("button",index===0?"active":"",label);b.type="button";b.dataset.filter=value;filters.append(b);});
  filterBar.append(search,filters);grid.parentElement.insertBefore(filterBar,grid);
  const oldTypes={"game-fortnite":"legacy","game-rocket":"racing","game-fall":"party","game-among":"party","game-roblox":"sandbox","game-minecraft":"sandbox"};
  grid.querySelectorAll(".game-tile").forEach(card=>{const cls=[...card.classList].find(v=>oldTypes[v]);card.dataset.genre=cls?oldTypes[cls]:"other";});
  const games=[
   ["Trackmania","Racing · time trials","racing","https://www.trackmania.com/"],
   ["Asphalt Legends","Arcade racing","racing","https://asphaltlegends.com/"],
   ["EA SPORTS FC","Football","sports","https://www.ea.com/games/ea-sports-fc"],
   ["Stumble Guys","Party obstacle courses","party","https://www.stumbleguys.com/"],
   ["Human Fall Flat","Physics puzzle platformer","party","https://www.humanfallflat.com/"],
   ["Chess.com","Chess · play and learn","puzzle","https://www.chess.com/"],
   ["Tetris","Classic puzzle game","puzzle","https://tetris.com/play-tetris"]
  ];
  const slug={"Trackmania":"trackmania","Asphalt Legends":"asphalt","EA SPORTS FC":"fc","Stumble Guys":"stumble","Human Fall Flat":"human","Chess.com":"chess","Tetris":"tetris"};
  games.forEach(([name,detail,genre,url])=>{
   const card=make("a","game-tile wc-extra-game wc-game-"+slug[name]);card.href=url;card.target="_blank";card.rel="noopener noreferrer";card.dataset.genre=genre;
   card.append(make("b","",name),make("small","",detail));grid.append(card);
  });
  let activeFilter="all";
  const applyFilters=()=>{
   const query=search.value.trim().toLowerCase();
   grid.querySelectorAll(".game-tile").forEach(card=>{
    const matchesGenre=activeFilter==="all"||card.dataset.genre===activeFilter;
    const matchesQuery=!query||card.textContent.toLowerCase().includes(query);
    card.hidden=!(matchesGenre&&matchesQuery);
   });
  };
  filters.addEventListener("click",event=>{const button=event.target.closest("[data-filter]");if(!button)return;activeFilter=button.dataset.filter;filters.querySelectorAll("button").forEach(b=>b.classList.toggle("active",b===button));applyFilters();});
  search.addEventListener("input",applyFilters);
 }

 /* Ensure the meeting deck follows the active Meetings or Gaming voice page. */
 syncCallDeck();
 window.wcRefreshGamingOverview?.();
})();


// WorldCall AI: text-only assistant available during a live one-to-one call.
(()=>{
 const button=$("toggleCallAI"),panel=$("callAIPanel"),close=$("closeCallAI"),form=$("callAIForm"),question=$("callAIQuestion"),transcript=$("callAITranscript"),status=$("callAIStatus"),send=$("callAISend"),share=$("shareCallAIAnswer");
 if(!button||!panel||!form)return;
 const addMessage=(kind,label,body)=>{const item=document.createElement("article");item.className="wc-call-ai-message "+kind;const heading=document.createElement("b");heading.textContent=label;const content=document.createElement("p");content.textContent=body;item.append(heading,content);transcript.append(item);transcript.scrollTop=transcript.scrollHeight;};
 button.addEventListener("click",()=>{if(!peer){status.textContent="Start a call before inviting AI.";return;}panel.classList.toggle("hidden");button.classList.toggle("active",!panel.classList.contains("hidden"));if(!panel.classList.contains("hidden"))question.focus();});
 close.addEventListener("click",()=>{panel.classList.add("hidden");button.classList.remove("active");});
 form.addEventListener("submit",event=>{event.preventDefault();const text=question.value.trim();if(!text||text.length>500)return;if(!peer){status.textContent="AI in a call is available once your friend joins.";return;}send.disabled=true;question.disabled=true;status.textContent="WorldCall AI is thinking…";addMessage("user","YOU",text);socket.timeout(45000).emit("call-ai-ask",{to:peer,question:text,shareWithFriend:share.checked},(err,result)=>{send.disabled=false;question.disabled=false;if(err){status.textContent="AI took too long to respond. Please try again.";return;}if(!result?.ok){status.textContent=result?.error||"AI is unavailable right now.";return;}question.value="";status.textContent="Answered by WorldCall AI.";});});
 socket.on("call-ai-answer",payload=>{if(!payload||!payload.answer)return;addMessage("assistant","WORLDCALL AI",payload.answer);if(payload.question&&payload.sender!==me?.number)addMessage("context",payload.senderName||"YOUR FRIEND",payload.question);if(panel.classList.contains("hidden")){panel.classList.remove("hidden");button.classList.add("active");}});
 socket.on("call-ai-unavailable",payload=>{if(payload?.message)status.textContent=payload.message;});
})();


// User-controlled AI writing help for the active chat draft. It never sends the message.
(()=>{
 const button=$("chatAiAssist"),input=$("chatInput");
 if(!button||!input)return;
 button.addEventListener("click",()=>{
  const draft=input.value.trim();
  if(!draft)return setState("Write a draft first, then ask WorldCall AI to improve it.");
  if(!me?.number)return setState("Sign in to use AI Assist.");
  button.disabled=true;button.textContent="✧ Working…";
  socket.timeout(130000).emit("standalone-ai-ask",{
   question:"Improve this message while keeping its original meaning, facts and intent. Make it clear and natural. Return only the revised message, without quotes or commentary. Do not add promises or details that were not in the draft.\n\n"+draft,
   history:[]
  },(error,result)=>{
   button.disabled=false;button.textContent="✧ AI Assist";
   if(error||!result?.ok)return setState(result?.error||"WorldCall AI could not improve this draft.");
   input.value=String(result.answer||"").trim();input.focus();
   setState("AI draft inserted. Review it before sending.");
  });
 });
})();
 
// WorldCall AI workspace and owner-only control center.
(()=>{
 const ai=$("worldCallAIWorkspace"),owner=$("worldCallOwnerConsole"),launch=$("openWorldCallAI");
 if(launch&&ai){
  const input=$("wcAiInput"),form=$("wcAiForm"),send=$("wcAiSend"),messages=$("wcAiMessages"),status=$("wcAiStatus");
  let thread=[];
  const key=()=>"worldcall_ai_thread_"+String(me?.number||"guest");
  const persist=()=>{try{localStorage.setItem(key(),JSON.stringify(thread.slice(-40)));}catch(e){}};
  const addMessage=(role,text)=>{
   const article=document.createElement("article");article.className="wc-ai-message "+role;
   const who=document.createElement("b");who.textContent=role==="user"?"YOU":"WORLDCALL AI";
   const body=document.createElement("p");body.textContent=text;article.append(who,body);messages.append(article);
  };
  const render=()=>{
   messages.replaceChildren();
   if(!thread.length){
    const welcome=document.createElement("div");welcome.className="wc-ai-welcome";
    const orb=document.createElement("div");orb.className="wc-ai-orb";orb.textContent="✧";
    const kicker=document.createElement("span");kicker.textContent="YOUR WORLD. YOUR IDEAS.";
    const title=document.createElement("h1");title.textContent="What are we figuring out today?";
    const desc=document.createElement("p");desc.textContent="Explore ideas, learn something new, solve problems or build something.";
    const suggestions=document.createElement("div");suggestions.className="wc-ai-suggestions";
    [["Explain a topic","Explain a difficult topic in simple steps."],["Brainstorm ideas","Help me brainstorm creative ideas."],["Coding help","Help me understand and improve some code."],["Translate text","Translate the following text into the language I specify. Preserve its meaning and tone. Ask me for the target language if I have not specified one."],["Summarize meeting notes","Turn my notes into a clear meeting summary with decisions, action items and open questions. Do not invent details."]].forEach(([label,prompt])=>{const b=document.createElement("button");b.type="button";b.textContent=label;b.onclick=()=>{input.value=prompt;input.focus();};suggestions.append(b);});
    welcome.append(orb,kicker,title,desc,suggestions);messages.append(welcome);
   }else thread.forEach(item=>addMessage(item.role,item.text));
   messages.scrollTop=messages.scrollHeight;
  };
  const openAI=()=>{
   if(!me){return;}
   try{const saved=JSON.parse(localStorage.getItem(key())||"[]");thread=Array.isArray(saved)?saved.filter(x=>x&&["user","assistant"].includes(x.role)&&typeof x.text==="string").slice(-40):[];}catch(e){thread=[];}
   render();ai.classList.remove("hidden");document.body.classList.add("wc-ai-open");input.focus();
  };
  const closeAI=()=>{ai.classList.add("hidden");document.body.classList.remove("wc-ai-open");};
  launch.addEventListener("click",openAI);$("wcAiClose").addEventListener("click",closeAI);
  ai.addEventListener("click",e=>{if(e.target===ai)closeAI();});
  $("wcAiNewChat").addEventListener("click",()=>{thread=[];persist();render();status.textContent="New conversation started.";});
  $("wcAiClear").addEventListener("click",()=>{thread=[];persist();render();status.textContent="Conversation cleared from this device.";});
  form.addEventListener("submit",e=>{
   e.preventDefault();const prompt=input.value.trim();if(!prompt||send.disabled)return;
   if(!me?.number){status.textContent="Sign in to use WorldCall AI.";return;}
   const previous=thread.slice(-12).map(x=>({role:x.role,text:x.text}));
   thread.push({role:"user",text:prompt});render();input.value="";send.disabled=true;input.disabled=true;status.textContent="WorldCall AI is thinking…";
   socket.timeout(130000).emit("standalone-ai-ask",{question:prompt,history:previous},(error,result)=>{
    send.disabled=false;input.disabled=false;
    if(error||!result?.ok){thread.pop();render();status.textContent=result?.error||"AI took too long. Please try again.";return;}
    thread.push({role:"assistant",text:result.answer});thread=thread.slice(-40);persist();render();status.textContent="Answered by WorldCall AI.";input.focus();
   });
  });
  input.addEventListener("keydown",e=>{if(e.key==="Enter"&&!e.shiftKey){e.preventDefault();form.requestSubmit();}});
 }
 const ownerButton=$("developerConsoleButton");
 if(ownerButton&&owner){
  const close=()=>owner.classList.add("hidden");
  $("wcOwnerClose").addEventListener("click",close);owner.addEventListener("click",e=>{if(e.target===owner)close();});
  const stats=$("wcOwnerStats"),services=$("wcOwnerServices"),users=$("wcOwnerUsers"),search=$("wcOwnerSearch");
  const maintenanceButton=$("wcMaintenanceToggle"),maintenanceLabel=$("wcMaintenanceStatus");
  const supportToggle=$("wcSupportAccessToggle"),supportStatus=$("wcSupportAccessStatus"),supportReport=$("wcSupportAccessReport"),supportOutput=$("wcSupportAccessReportOutput"),supportHistory=$("wcSupportAccessHistory");
  let supportEnabled=false;
  const renderSupportHistory=items=>{
   if(!supportHistory)return;
   supportHistory.replaceChildren();
   if(!items?.length){supportHistory.textContent="No access changes recorded.";return;}
   const heading=document.createElement("b");heading.textContent="Recent consent changes";supportHistory.append(heading);
   items.forEach(item=>{const row=document.createElement("div");const date=new Date(item.at);row.textContent=(item.enabled?"Enabled":"Disabled")+" · "+(Number.isNaN(date.getTime())?"time unavailable":date.toLocaleString());supportHistory.append(row);});
  };
  const loadSupportAccess=()=>{
   socket.timeout(10000).emit("owner:support-access:get",{},(err,data)=>{
    if(err||!data?.ok){if(supportStatus)supportStatus.textContent=data?.error||"Consent setting unavailable.";return;}
    supportEnabled=data.enabled===true;
    if(supportStatus)supportStatus.textContent=supportEnabled?"ON · redacted technical report generation is permitted only after an explicit request.":"OFF · no support diagnostics can be generated.";
    if(supportToggle)supportToggle.textContent=supportEnabled?"Revoke support access":"Enable support diagnostics";
    if(supportReport)supportReport.disabled=!supportEnabled;
    renderSupportHistory(data.history);
   });
  };
  supportToggle?.addEventListener("click",()=>{
   if(me?.isDeveloper!==true||me?.role!=="developer")return;
   const next=!supportEnabled;
   if(!confirm(next?"Enable limited technical diagnostics? This does not grant access to email, messages, contacts, recordings, passwords or files.":"Revoke support diagnostics now?"))return;
   supportToggle.disabled=true;
   socket.timeout(12000).emit("owner:support-access:set",{enabled:next},(err,data)=>{
    supportToggle.disabled=false;
    if(err||!data?.ok){if(supportStatus)supportStatus.textContent=data?.error||"Could not update support access.";return;}
    supportEnabled=data.enabled===true;loadSupportAccess();
    if(supportOutput){supportOutput.classList.add("hidden");supportOutput.textContent="";}
   });
  });
  supportReport?.addEventListener("click",()=>{
   if(!supportEnabled||me?.isDeveloper!==true||me?.role!=="developer")return;
   supportReport.disabled=true;if(supportStatus)supportStatus.textContent="Generating approved technical report…";
   socket.timeout(12000).emit("owner:support-access:report",{},(err,data)=>{
    supportReport.disabled=!supportEnabled;
    if(err||!data?.ok){if(supportStatus)supportStatus.textContent=data?.error||"Report could not be generated.";return;}
    if(supportOutput){supportOutput.textContent=JSON.stringify(data.report,null,2);supportOutput.classList.remove("hidden");}
    if(supportStatus)supportStatus.textContent="Report generated. Review it before sharing; it contains technical service and runtime information only.";
   });
  });

  let maintenanceEnabled=false;
  const loadMaintenance=()=>{
   socket.timeout(10000).emit("owner:maintenance:get",{},(err,data)=>{
    if(err||!data?.ok){if(maintenanceLabel)maintenanceLabel.textContent=data?.error||"Maintenance status unavailable.";return;}
    maintenanceEnabled=data.enabled===true;
    if(maintenanceLabel)maintenanceLabel.textContent=maintenanceEnabled?"Maintenance is ON · customers are blocked":"Maintenance is OFF · customers can use WorldCall";
    if(maintenanceButton)maintenanceButton.textContent=maintenanceEnabled?"Turn maintenance OFF":"Turn maintenance ON";
   });
  };
  maintenanceButton?.addEventListener("click",()=>{
   if(me?.isDeveloper!==true||me?.role!=="developer")return;
   const next=!maintenanceEnabled;
   if(!confirm(next?"Turn on maintenance? Customers will be blocked and see the development screen.":"Turn off maintenance? Customers will be able to use WorldCall again."))return;
   maintenanceButton.disabled=true;
   socket.timeout(12000).emit("owner:maintenance:set",{enabled:next},(err,data)=>{
    maintenanceButton.disabled=false;
    if(err||!data?.ok){if(maintenanceLabel)maintenanceLabel.textContent=data?.error||"Could not update maintenance mode.";return;}
    maintenanceEnabled=data.enabled===true;
    if(maintenanceLabel)maintenanceLabel.textContent=maintenanceEnabled?"Maintenance is ON · customers are blocked":"Maintenance is OFF · customers can use WorldCall";
    maintenanceButton.textContent=maintenanceEnabled?"Turn maintenance OFF":"Turn maintenance ON";
   });
  });
  const loadOverview=()=>{
   socket.timeout(12000).emit("owner:overview",{},(err,data)=>{
    if(err||!data?.ok){services.textContent=data?.error||"Owner console could not connect.";return;}
    const s=data.stats;stats.innerHTML="";
     const uptime=Math.max(0,Number(s.uptimeSeconds)||0);
     const uptimeLabel=uptime>=86400?Math.floor(uptime/86400)+"d "+Math.floor((uptime%86400)/3600)+"h":uptime>=3600?Math.floor(uptime/3600)+"h "+Math.floor((uptime%3600)/60)+"m":Math.floor(uptime/60)+"m";
     [["ACCOUNTS",s.accounts],["VERIFIED",s.verified],["ONLINE",s.online],["NEW THIS WEEK",s.newThisWeek],["ACTIVE GROUP CALLS",s.activeGroupCalls],["CALL PARTICIPANTS",s.callParticipants],["SERVER UPTIME",uptimeLabel],["MEMORY RSS",String(s.memoryRssMb)+" MB"]].forEach(([label,value])=>{const card=document.createElement("article"),small=document.createElement("small"),b=document.createElement("b");small.textContent=label;b.textContent=value??"—";card.append(small,b);stats.append(card);});

     services.textContent="Services · Database: "+data.environment.database+" · AI model endpoint: "+(data.environment.ai?"configured":"missing")+" · Email: "+(data.environment.email?"configured":"missing")+" · Phone voice: "+(data.environment.voice?"configured":"not configured")+" · TURN relay: "+(data.environment.turnRelay?"configured":"not configured");
   });
  };
  const loadUsers=()=>{
   socket.timeout(12000).emit("owner:users",{query:search.value.trim()},(err,data)=>{
    users.replaceChildren();if(err||!data?.ok){users.textContent=data?.error||"Could not load customer accounts.";return;}
    if(!data.users.length){users.textContent="No matching accounts.";return;}
    data.users.forEach(item=>{
     const row=document.createElement("article"),main=document.createElement("div"),name=document.createElement("b"),email=document.createElement("small"),meta=document.createElement("span");
     name.textContent=item.name+" · "+item.number;email.textContent=item.email+" · @"+item.username;meta.textContent=item.verified?"Verified":"Unverified";
     const controls=document.createElement("div");controls.className="wc-owner-plan-actions";
     const duration=document.createElement("select");duration.setAttribute("aria-label","Grant duration");
     [["30","30 days"],["180","6 months"],["365","1 year"],["0","Lifetime"]].forEach(([value,label])=>{const option=document.createElement("option");option.value=value;option.textContent=label;duration.append(option);});
     const pro=document.createElement("button");pro.type="button";pro.className="wc-owner-grant";pro.textContent="Grant Pro";
     const ultimate=document.createElement("button");ultimate.type="button";ultimate.className="wc-owner-grant wc-owner-grant-ultimate";ultimate.textContent="Grant Ultimate";
     const revoke=document.createElement("button");revoke.type="button";revoke.className="wc-owner-revoke";revoke.textContent="Revoke";
     const planLabel=document.createElement("small");planLabel.className="wc-owner-plan-label";planLabel.textContent="Plan: "+String(item.plan||"free").toUpperCase()+(item.planEndsAt?" · ends "+new Date(item.planEndsAt).toLocaleDateString():"");
     const grant=(plan,button)=>{if(me?.isDeveloper!==true||me?.role!=="developer")return;if(!confirm("Grant "+plan.toUpperCase()+" free access to "+item.name+" ("+item.number+") for "+duration.options[duration.selectedIndex].text+"?"))return;button.disabled=true;socket.timeout(12000).emit("owner:subscription:grant",{number:item.number,plan,days:Number(duration.value)},(error,result)=>{button.disabled=false;if(error||!result?.ok){alert(result?.error||"Could not grant subscription.");return;}loadUsers();});};
     pro.addEventListener("click",()=>grant("pro",pro));ultimate.addEventListener("click",()=>grant("ultimate",ultimate));
     revoke.addEventListener("click",()=>{if(me?.isDeveloper!==true||me?.role!=="developer"||!confirm("Revoke this active subscription?"))return;revoke.disabled=true;socket.timeout(12000).emit("owner:subscription:revoke",{number:item.number},(error,result)=>{revoke.disabled=false;if(error||!result?.ok){alert(result?.error||"Could not revoke subscription.");return;}loadUsers();});});
     controls.append(duration,pro,ultimate);if(item.plan&&item.plan!=="free")controls.append(revoke);
     main.className="wc-owner-user-identity";main.append(name,email);row.append(main,meta,planLabel,controls);users.append(row);
    });
   });
  };
   const refreshButton=$("wcOwnerRefresh");
   refreshButton?.addEventListener("click",()=>{refreshButton.disabled=true;loadOverview();loadUsers();window.setTimeout(()=>{refreshButton.disabled=false;},1200);});
  let searchTimer;
  search.addEventListener("input",()=>{clearTimeout(searchTimer);searchTimer=setTimeout(loadUsers,250);});
  ownerButton.addEventListener("click",()=>{
   if(me?.isDeveloper!==true||me?.role!=="developer")return;
   owner.classList.remove("hidden");stats.textContent="Loading…";services.textContent="Checking services…";users.textContent="Loading accounts…";loadOverview();loadUsers();loadMaintenance();loadSupportAccess();
  });
 }
})();

(()=>{
 const overlay=$("worldCallPlans"),open=$("openPlansButton"),close=$("wcPlansClose");
 if(!overlay||!open||!close)return;
 const current=$("wcCurrentPlan"),expiry=$("wcPlanExpiry");
 let activePlan="free",themePhotoData="";
 const themePrompt=$("wcThemePrompt"),themeImage=$("wcThemeImage"),themeStatus=$("wcThemeStatus");
 const themeStoreKey=()=> "worldcall_custom_theme_"+(me?.number||"guest");
 const applyCustomTheme=()=>{
  if(!["pro","ultimate"].includes(activePlan)){if(themeStatus)themeStatus.textContent="Theme Studio is included with Pro and Ultimate. Upgrade to unlock it.";return;}
  const prompt=(themePrompt?.value||"").trim();
  if(!prompt&&!themePhotoData){if(themeStatus)themeStatus.textContent="Describe a theme or upload a photo first.";return;}
  const lower=prompt.toLowerCase();
  let mood="aurora";
  if(/ocean|sea|water|blue|ice/.test(lower))mood="cyber";
  else if(/hero|superhero|cosmic|space|galaxy|violet/.test(lower))mood="violet";
  else if(/car|g.?wagon|ferrari|racer|forest|green/.test(lower))mood="emerald";
  document.body.dataset.appTheme=mood;
  const stage=document.querySelector(".wc-theme-studio");
  if(themePhotoData){document.body.style.setProperty("--wc-custom-wallpaper",'url("'+themePhotoData+'")');document.body.classList.add("wc-has-custom-wallpaper");}
  else{document.body.style.removeProperty("--wc-custom-wallpaper");document.body.classList.remove("wc-has-custom-wallpaper");}
  try{localStorage.setItem(themeStoreKey(),JSON.stringify({prompt,mood,photo:themePhotoData}));}catch(e){if(themeStatus)themeStatus.textContent="Theme applied, but the photo is too large to save. Try a smaller image.";return;}
  if(themeStatus)themeStatus.textContent="Theme applied on this device. The prompt sets the colour mood; the uploaded photo supplies the real image.";
 };
 document.querySelectorAll("[data-prompt]").forEach(button=>button.addEventListener("click",()=>{if(themePrompt)themePrompt.value=button.dataset.prompt;}));
 themeImage?.addEventListener("change",()=>{
  const file=themeImage.files?.[0];if(!file)return;
  if(!["image/jpeg","image/png","image/webp"].includes(file.type)||file.size>5*1024*1024){themeImage.value="";if(themeStatus)themeStatus.textContent="Choose a JPG, PNG or WebP photo under 5 MB.";return;}
  const reader=new FileReader();reader.onload=()=>{themePhotoData=String(reader.result||"");if(themeStatus)themeStatus.textContent="Photo ready. Apply the theme to preview it.";};reader.readAsDataURL(file);
 });
 $("wcThemeApply")?.addEventListener("click",applyCustomTheme);
 $("wcThemeClear")?.addEventListener("click",()=>{
  themePhotoData="";if(themeImage)themeImage.value="";if(themePrompt)themePrompt.value="";
  document.body.style.removeProperty("--wc-custom-wallpaper");document.body.classList.remove("wc-has-custom-wallpaper");
  localStorage.removeItem(themeStoreKey());if(themeStatus)themeStatus.textContent="Custom theme cleared.";
 });

 const billing=$("wcBillingPeriod"),proPrice=$("wcProPrice"),ultimatePrice=$("wcUltimatePrice"),billingSavings=$("wcBillingSavings");
 const renderBilling=()=>{const period=billing?.value||"month";const prices={month:{pro:"₹149",ultimate:"₹299",suffix:"/ month",note:"Flexible monthly billing."},half:{pro:"₹799",ultimate:"₹1,599",suffix:"/ 6 months",note:"6-month bundle pricing · Pro saves ₹95; Ultimate saves ₹195 versus six monthly payments."},year:{pro:"₹1,499",ultimate:"₹2,999",suffix:"/ year",note:"Annual pricing · Pro saves ₹289; Ultimate saves ₹589 versus twelve monthly payments."}}[period];if(proPrice)proPrice.innerHTML=prices.pro+" <small>"+prices.suffix+"</small>";if(ultimatePrice)ultimatePrice.innerHTML=prices.ultimate+" <small>"+prices.suffix+"</small>";if(billingSavings)billingSavings.textContent=prices.note;};
 billing?.addEventListener("change",renderBilling);renderBilling();
 const refresh=()=>{
  if(!me?.number||!socket.connected){current.textContent="FREE";expiry.textContent="Sign in to check your membership.";return;}
  socket.timeout(10000).emit("subscription:status",{},(error,data)=>{
   if(error||!data?.ok){expiry.textContent=data?.error||"Could not load membership status.";return;}
   const plan=String(data.plan||"free").toLowerCase();activePlan=plan;current.textContent=plan.toUpperCase();
   expiry.textContent=plan==="FREE"?"Core WorldCall features stay available on Free.":data.endsAt?"Active until "+new Date(data.endsAt).toLocaleDateString():"Active · Lifetime access";
  });
 };
 const show=()=>{if(!me)return;overlay.classList.remove("hidden");refresh();};
 const hide=()=>overlay.classList.add("hidden");
 open.addEventListener("click",show);close.addEventListener("click",hide);
 overlay.addEventListener("click",event=>{if(event.target===overlay)hide();});
 window.addEventListener("worldcall:authenticated",refresh);
})();
