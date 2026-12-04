using System;
using System.IO;
using System.IO.Compression;
using System.Reflection;
using System.Diagnostics;
using System.Threading;
using System.Threading.Tasks;
using System.Windows.Forms;
using System.Drawing;
class Launcher {
 [STAThread] static void Main() {
  Application.EnableVisualStyles();
  var form=new Form {Text="NextChat",Width=410,Height=150,StartPosition=FormStartPosition.CenterScreen,FormBorderStyle=FormBorderStyle.FixedDialog,MaximizeBox=false,MinimizeBox=false};
  var label=new Label {Text="正在准备桌面助手，请稍候…",Dock=DockStyle.Fill,TextAlign=ContentAlignment.MiddleCenter,Font=new Font("Microsoft YaHei UI",11)};form.Controls.Add(label);
  form.Shown+=async delegate {try {await Task.Run((Action)Prepare);form.Close();}catch(Exception e){MessageBox.Show("启动失败："+e.Message,"NextChat");form.Close();}};
  Application.Run(form);
 }
 static void Prepare(){
  string root=Path.Combine(Environment.GetFolderPath(Environment.SpecialFolder.LocalApplicationData),"IntranetAssistant"),target=Path.Combine(root,"app-1.0.0-nextchat");
  using(var mutex=new Mutex(false,"Local\\IntranetAssistantExtractV2")) {
   bool acquired=false;try {try {acquired=mutex.WaitOne(180000);}catch(AbandonedMutexException){acquired=true;}if(!acquired)throw new Exception("另一个启动程序正在准备，请稍后重试。");
    if(!File.Exists(Path.Combine(target,"ready"))) {
     Directory.CreateDirectory(root);string staging=Path.Combine(root,"preparing-"+Guid.NewGuid().ToString("N"));Directory.CreateDirectory(staging);
     using(var stream=Assembly.GetExecutingAssembly().GetManifestResourceStream("payload"))using(var zip=new ZipArchive(stream,ZipArchiveMode.Read)) {
      foreach(var entry in zip.Entries){string output=Path.GetFullPath(Path.Combine(staging,entry.FullName));if(!output.StartsWith(staging+Path.DirectorySeparatorChar,StringComparison.OrdinalIgnoreCase))throw new Exception("安装包路径无效。");if(entry.Name.Length==0){Directory.CreateDirectory(output);continue;}Directory.CreateDirectory(Path.GetDirectoryName(output));using(var input=entry.Open())using(var file=File.Create(output)){input.CopyTo(file);}}
     }
     File.WriteAllText(Path.Combine(staging,"ready"),"1.0.0-nextchat");
     if(Directory.Exists(target))throw new Exception("发现未完成的安装目录，请联系管理员处理："+target);
     Directory.Move(staging,target);
    }
   }finally{if(acquired)mutex.ReleaseMutex();}
  }
  Process.Start(new ProcessStartInfo(Path.Combine(target,"NextChat.exe")){WorkingDirectory=target,UseShellExecute=false});
 }
}
