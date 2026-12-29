// Command grammar is deliberately anchored. Quoted text inside a new command
// must not be interpreted as a request to resume a suspended operation.
export function intent(text='') {
  const s=text.normalize('NFKC').replace(/[\s，。！？、,.!?]/gu,'').replace(/^(?:麻烦|请|你|帮我|先)+/,'')
  if (/^(?:停一下|停一停|等一会儿|稍等一下|先别操作了)$/.test(s)) return 'pause'
  if (/^(?:停|停止|取消|结束|别做了|不用了|算了|不要继续)(?:吧|了|执行|操作|当前任务|任务|一下)?$/.test(s)) return 'cancel'
  if (/^(?:等下|稍等|等一等|等一下|等等|暂停|停一下|等会儿|先别动)(?:吧|一下|任务|执行|操作)?$/.test(s)) return 'pause'
  if (/^(?:继续|恢复|接着)(?:执行|完成|做|操作)?(?:(?:上次|之前|刚才|刚刚|刚|原来|上一个|刚才那个)的?)?(?:那个|这个)?(?:任务|操作|指令|工作)?(?:吧|一下)?$/.test(s)) return 'resume'
  if (/^(?:继续|接着)(?:刚刚|刚才|上次)(?:没做完|没完成)的(?:任务|工作)$/.test(s)) return 'resume'
  if (/^(?:还|是否|能否|是不是|到底|现在|刚才|刚刚|之前|你)*(?:还记得|记得|记不记得|忘了|还知道|知道|做到哪|进行到哪|做完了没|任务进度|进度如何|进度怎么样|汇报进度|在干什么|在干嘛|在做什么|在做啥|做了什么|做什么|干什么|什么任务|还在做|还在干|我让你|我叫你|我刚才让你|我刚刚让你|为什么停|怎么停)/.test(s) &&
      /什么|干嘛|哪|进度|任务|吗|没有|了没|为什么停|怎么停|做啥/.test(s)) return 'status'
  return 'new'
}
