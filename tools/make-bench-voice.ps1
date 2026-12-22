# Run from repository root with Windows PowerShell (System.Speech).
param([switch]$Fast)
$ErrorActionPreference='Stop'
Add-Type -AssemblyName System.Speech
$voice=New-Object System.Speech.Synthesis.SpeechSynthesizer
$voice.SelectVoiceByHints([System.Speech.Synthesis.VoiceGender]::Female,[System.Speech.Synthesis.VoiceAge]::Adult,0,[cultureinfo]'zh-CN')
$voice.Rate=if($Fast){5}else{2}
$suffix=if($Fast){'-fast'}else{''}
$format=New-Object System.Speech.AudioFormat.SpeechAudioFormatInfo(16000, [System.Speech.AudioFormat.AudioBitsPerSample]::Sixteen, [System.Speech.AudioFormat.AudioChannel]::Mono)
$cases=[ordered]@{
  extended='在当前页面依次点击北京、上海、杭州、南京、成都、武汉、长沙、广州、天津、深圳、西安、宁波、青岛、厦门、三亚、苏州，共十六个城市，点完就停。'
  dense='请点击右边的蓝莓按钮。'
  small='点击下方的月亮按钮。'
  route='请在这个页面依次点击北京、上海、杭州、南京、成都、武汉、长沙、广州，全部点完就停。'
  form='请在当前页面填写活动信息，标题输入春游，人数输入八，选择周六、上午、公园，最后点击预览。'
  wizard='请帮我在当前页面设置行程，先选杭州，再选高铁，点下一步，选择周日和下午，再点下一步，选双人和靠窗，最后点预览。'
}
[void][System.IO.Directory]::CreateDirectory("$PWD\tools\live-data")
foreach($entry in $cases.GetEnumerator()){
  $voice.SetOutputToWaveFile("$PWD\tools\live-data\$($entry.Key)$suffix.wav",$format)
  $voice.Speak($entry.Value)
  $voice.SetOutputToNull()
}
$voice.Dispose()
