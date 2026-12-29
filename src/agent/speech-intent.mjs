import {intent} from './command-intent.mjs'

// Tiny nearest-centroid text model trained locally from labelled examples.
// Character n-grams avoid a tokenizer dependency. Scores are similarity margins,
// not calibrated probabilities or proof of who spoke.
const examples={
 ambient:['妈我马上就来','爸我晚点回家','兄弟你快看','老师再见','大家吃什么','同学你等等','你们先走','老婆帮我开门','老公你先去','晚上吃什么','哈哈哈哈','你在跟谁聊天','我打个电话','你作业写完了吗','把门关上','你坐这边','小王帮我打开电脑','欢迎点赞关注','感谢收看','记得三连','谢谢大家','这个人是谁','你先吃吧','你把手机递给我','明天见'],
 status:['刚才让你做什么','还记得你的任务吗','做到哪一步了','任务进度怎么样','你现在正在做什么','怎么不动了','为什么还没做完','进度如何','你执行到第几步了','你有没有忘记刚才的任务','你在干什么','刚刚说的是什么任务','现在的任务是什么','你是不是卡住了','刚才让你干嘛来着'],
 change:['换一个任务','改成搜索音乐','改成打开浏览器','帮我打开微信','帮我打开网页','切换任务','重新搜索','改成播放下一个视频','换个关键词搜索','修改任务','不对我要搜索别的','把电脑音量调低','在电脑上打开应用','改成在浏览器里打开','换成第二个视频','不要第一个打开第二个'],
 vague:['换一个吧','换个吧','声音小一点','这个不好看','算了吧','等一下','你先别动','行了','不要这个','好吧','就这样吧','不用了','听不清','可以了','这个不对','好的','别弄了','不太行','等我一下','这个可以','慢点']
}
const norm=s=>s.normalize('NFKC').toLowerCase().replace(/[\s\p{P}\p{S}]/gu,'')
function tokens(s) {
  const set=new Set()
  for(const n of [1,2,3]) for(let i=0;i<=s.length-n;i++) set.add(s.slice(i,i+n))
  return set
}
const docs=Object.entries(examples).flatMap(([label,lines])=>lines.map(line=>[label,tokens(norm(line))]))
const df=new Map()
for(const [,xs] of docs) for(const x of xs) df.set(x,(df.get(x)||0)+1)
function vector(xs){
  const v=new Map()
  for(const x of xs) if(df.has(x))v.set(x,Math.log((docs.length+1)/df.get(x))*Math.sqrt(x.length))
  return unit(v)
}
function unit(v){
  const length=Math.hypot(...v.values())||1
  for(const [k,w] of v)v.set(k,w/length)
  return v
}
const centers={}
for(const [label,xs] of docs){
  const c=centers[label]??=new Map()
  for(const [k,w] of vector(xs)) c.set(k,(c.get(k)||0)+w)
}
for(const c of Object.values(centers))unit(c)

// Generic action words do not identify the object being corrected. Matching
// only the meaningful part lets any title, name, folder, number or control be
// recognized without a fixed vocabulary.
const generic=/打开|帮我|一下|电脑|浏览|搜索|搜|播放|点击|点开|输入|键入|找|选择|切换|设置|调整|拖动|拖|滑动|滑|滚动|关闭|启动|进入|运行|安装|下载|上传|删除|发送|提交|保存/
const fillers=/^(?:呃|嗯|哦|啊)+/u
const trailing=/(?:啊|呀|呢|哎[呦哟呀]?|唉|我[操靠]|又是|又来了|说错了|听错了|哦|噢|呃|嗯)+$/u
const backchannel=/^(?:嗯+|哦+|啊+|呃+|好的|好|好吧|行|可以|没事|谢谢+|对的|是的|收到|明白|知道了|哈哈哈*|嘿嘿|喂|诶|哎|这个|那个)$/
const question=/吗|呢|么|什么|怎么|为什么|哪|谁|几|多少|是否|能不能|可不可以|是不是|如何|怎样/
const leadingCommand=/^(?:应该|需要|要不要|可以|不如|还是)?(?:打开|启动|关闭|点击|点开|点|找|选择|搜索|搜|输入|键入|播放|暂停|取消|继续|删除|发送|提交|购买|支付|确认|退出|保存|返回|刷新|滚动|复制|粘贴|下载|上传|安装|运行|切换|换成|改成|重新|换一个|换个)/
const extraCommand=/(?:[，,；;、]\s*|(?:然后|接着|再|并且|并|顺便|另外|之后|最后)\s*)(?:打开|启动|关闭|搜索|输入|播放|暂停|继续|删除|发送|提交|购买|支付|下载|安装|运行|切换|退出|重启)/

export function classifySpeech(text,goal='',options={}){
  const line=norm(text.slice(0,256))
  const address=/^(?:你好)?(?:小助手|电脑助手|语音助手|助手|skydive)/
  const direct=address.test(line)
  const s=line.replace(address,'')
  if(!s)return direct?{decision:'pause',reason:'addressed'}:{decision:'ignore',reason:'empty'}
  const xs=tokens(s), v=vector(xs)
  const [[label,score],[,runner]]=Object.entries(centers).map(([label,c])=>
    [label,[...v].reduce((sum,[k,w])=>sum+w*(c.get(k)||0),0)]).sort((a,b)=>b[1]-a[1])
  const context=norm(typeof options==='string'?options:(options?.context||goal))
  const related=[...xs].some(x=>x.length>=2 && !generic.test(x) && context.includes(x))
  const out=(decision,reason,extra={})=>({decision,reason,label,related,margin:Math.round(1000*(score-runner)),...extra})
  // Classify a normalized copy. Return the original spelling for names,
  // version numbers, filenames, hyphens and meaningful spaces.
  const clean=x=>{
    const compact=x.replace(fillers,'').replace(trailing,'')
    const words=text.trim().replace(/^(?:你好[，, ]*)?(?:小助手|电脑助手|语音助手|助手|skydive)[，, ]*/i,'')
      .replace(/^(?:我刚才说的是|我说的是|我指的是|不对[，, ]*是)[，, ]*/,'')
      .replace(/[，。！？]+$/u,'').replace(/(?<=\p{Script=Han})，(?=\p{Script=Han})/gu,'')
    return words && norm(words)===compact ? words : compact
  }
  const correction=(content,reason)=>({...out('supplement',reason,{correction:true}),related:true,
    detail:'用户纠正：'+clean(content).slice(0,150)})
  const candidate=content=>({...out('candidate','possible_correction'),detail:clean(content).slice(0,150)})
  if(/^(?:妈妈?|爸爸?|老公|老婆|宝贝|哥哥?|姐姐?|同学|同事|老师|兄弟|大家|你们|小[王李张陈刘])/.test(s))
    return out('ignore','bystander')
  if(/^(?:你|请|先)*(?:不要|不许|别|不用|无需)(?:取消|暂停|停|切换|换成|改成)/.test(s) && !/别点|别搜|别动|不对|错了/.test(s)) return out('ignore','negated')
  if(/^(?:叫他|叫她|他说|她说|她问|他问|输入|翻译)/.test(s))return out('ignore','reported')
  if(/^(?:请|你|先)*(?:取消当前任务|取消这个任务|取消任务|停止当前任务|结束当前任务)$/.test(s) ||
      (direct && /^(?:请)?(?:取消|结束任务)$/.test(s)))return out('cancel','explicit')
  const command=s.replace(/^(?:你|先|请|给我|赶紧|快|马上|喂|诶|哎|我说|我让你|我叫你)+/,'')
  if(/^(?:停+(?=下|止|一|会|住|吧|啊|呀|了|$)|暂停|等一下|等会儿|等等|等下|别动|别弄|别点|别搜|别再|别操作|不要再|不要继续|不要搜|不要点|住手|够了|算了|不用了|取消了|打住|stop\b)/.test(command))
    return out('pause','stop')
  // A stop word after a short noun phrase is still a stop request. Pronouns
  // at the front usually mean someone else is speaking.
  if(/(?:停一下|暂停任务|别动|别点|等一下|住手|停止操作)$/.test(s) && s.length<=16 &&
     !/^(?:他|她|它|他们|她们|咱们|大家)/.test(s))return out('pause','stop')
  if(/^(?:进度|任务进度|当前进度|进度如何|进度怎么样|任务进行得怎么样|任务进展如何|忙什么来着)$/.test(s) ||
     intent(s)==='status' ||
     (label==='status' && score>.15 && score-runner>.09 && /(?:进度|任务|执行|做到|做完|卡住)/.test(s) &&
      /(?:吗|呢|如何|怎么样|到哪|什么|为什么|是不是|有没有|了没|记得|忘记|在干|在做)/.test(s)))
    return out('status','progress')
  // Route clearly addressed changes, leaving their meaning to the actor.
  // Keep the original utterance for open-ended revisions (including negations).
  if(direct && /^(?:请)?(?:切换任务|换个任务|换一个任务|修改任务|帮我打开)/.test(s))
    return out('confirm','addressed')
  const explicitlyRevising=/^(?:我刚才说的是|我说的是|我指的是|听错了|你听错了|应该是|不对|不是|换成|改成|换一个吧|不要这个|我让你|我要的是|你怎么又|你点的不是)/.test(s)
  const rejection=/^(?:这个|那个)?(?:刚才|刚刚|好像)?(?:又|还是)?.{0,5}(?:不对|错了|不是这个)/.test(command)
  if((explicitlyRevising||rejection) && !extraCommand.test(text)){
    const content=s.replace(/^(?:我刚才说的是|我说的是|我指的是|不对是)/,'')
    return correction(content||s,'explicit_correction')
  }
  const raw=text.trim()
  const isQuestion=question.test(s)
  const newCommand=leadingCommand.test(command)
  const hasExtra=extraCommand.test(raw)
  const smallTalk=backchannel.test(s)
  const inGoal=!!goal && norm(goal).includes(s)
  const confidentAmbient=label==='ambient' && score>runner+.025
  if(smallTalk)return out('ignore','backchannel')
  if(hasExtra){
    if(direct)return out('confirm','addressed')
    return out('ignore','extra_command')
  }
  if(!isQuestion && s.length>=2){
    if(newCommand){
      if(direct)return out('confirm','addressed')
      if(inGoal || related)return candidate(s)
      return out('ignore','background')
    }
    if(confidentAmbient && !direct)return out('ignore','chat')
    if(direct || inGoal || related || s.length<=24)return candidate(s)
  }
  if(label==='ambient' && score>runner+.025)return out('ignore','chat')
  if(related && /^(?:请|你|先)*(?:改成|换成|换个|修改|重新|不对)/.test(s))
    return candidate(s)
  return out('ignore','background')
}
