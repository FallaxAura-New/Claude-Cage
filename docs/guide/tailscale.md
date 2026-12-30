---
title: Tailscale 私网
description: 登录 Tailscale，让 Cage 加入自己的私网，查看设备并连接 SSH、Web 与其他 TCP 服务。
group: 日常工作
order: 6.5
keywords: Tailscale tailnet 设备 私网 SSH Web TCP 代理
---

## 登录并加入私网

工作台左侧「浏览器」下方的「Tailscale」，用于将当前 Cage 环境作为一台独立设备加入你的 Tailscale 网络。登录状态保存在环境磁盘中，切换工作台页面后仍保持连接。本机、手机或服务器也需要安装 Tailscale，并加入同一网络。

启动 Cage 环境，点击左侧「Tailscale」，在工作台主区域选择「连接并登录」。Cage 会切换到内置浏览器，打开 Tailscale 官方授权页。授权完成后会自动回到设备清单。若浏览器询问是否打开应用，确认即可返回当前环境的 Tailscale 页面。你也可以随时点击左侧「Tailscale」查看进度。连接成功后，可看到当前账号、网络名称、Cage 的私网地址与设备清单。网络要求设备审批时，面板显示「等待管理员批准」，由网络管理员在 Tailscale 管理台批准 Cage 后即可继续。

Google 登录若提示“此浏览器或应用可能不安全”，先更新 Cage 与环境组件，停止并重新启动环境，再回到 Tailscale 面板点击「重新发起登录」。浏览器启动设置需要重启环境才能生效，请从新授权页继续操作。网页登录状态和设备身份保存在原有个人数据中。

首次使用时需点击「安装 Tailscale」。已安装的 Tailscale 会随环境组件同步更新，设备身份和 SSH 公钥保留。

## 使用自建 Headscale 控制服务器

默认连接 Tailscale 官方控制服务器。如需接入自建 Headscale，在 Tailscale 面板展开「控制服务器」，填写 HTTPS 根地址（例如 `https://headscale.example.com` 或带端口的 `https://headscale.example.com:8443`）并保存；留空或点击「恢复官方服务」可切回官方服务。

- **安全边界**：只接受 `https://` 根地址（不包含路径、凭据、查询串或片段）。授权登录页只放行与已保存控制服务器同源的 HTTPS 链接；配置文件损坏时拒绝连接，不静默回退到官方服务，且忽略客机内的 `TS_CONTROL_URL` 环境变量。
- **多服务器身份隔离**：官方服务继续使用原有节点目录，每个自建控制服务器的设备身份独立保存在各自子目录中；在官方与多个自建服务器之间切换不会覆盖原有身份，已添加的 SSH 公钥保留。环境重启后自动保持当前所选控制服务器。
- **网络限制不变**：自建控制服务器同样经 Cage 受控代理出口访问，不启用系统 VPN、子网路由、出口节点或公网直连。
- **切换不会注销原服务器上的本机**：切换控制服务器只断开当前连接，原服务器上的设备身份留在本机对应目录中，本机也仍留在原服务器的设备列表里。如需在原服务器上注销本机，先在原服务器连接状态下点击「退出登录」，再切换控制服务器。
- **自建服务器不向 Tailscale 上传日志**：使用自建控制服务器时，Tailscale 客户端的运行日志不上传到 Tailscale 的日志服务（`log.tailscale.com`），从连接一开始即生效，不等待控制服务器下发设置；使用官方服务时保持 Tailscale 客户端的默认行为。
- **设备名称**：设备身份以这台虚拟环境的中性主机名注册，去掉 `cage`、`lima` 等安装标记，不再附加 `cage-` 前缀；此前版本创建的已登录设备会在升级后按新名称登记，并在面板中提示一次改名（在 Tailscale 管理后台手动改过的名称仍以管理后台为准）。

设备清单显示当前网络允许 Cage 发现的设备，在线设备排在前面，支持按名称、系统或私网地址搜索。清单为空时，先检查其他设备是否加入同一网络，以及网络的设备访问规则。

## 使用设备上的服务

在设备旁点击「使用设备」，按服务类型选择连接方式。设备在线表示它已连接 Tailscale，服务是否可用仍取决于目标设备是否启动该服务、端口和访问权限。

### Web、数据库与其他 TCP 服务

例如，服务器上的开发网站监听端口 `8080`：填写「服务端口」为 `8080`，点击「创建连接地址」。面板会给出类似 `127.0.0.1:32123` 的地址，在 Cage 内的应用中使用这个地址，即可连接到该设备的 `8080` 端口。HTTP 网站可直接点击「打开 HTTP 页面」。数据库客户端等应用填写此地址和对应端口，并按目标服务的要求认证。

这些地址只在当前 Cage 环境内生效，在宿主机打开同一个回环地址无法连接。映射不修改目标服务的登录方式。HTTPS 和其他要求目标域名与证书一致的服务，应使用下述私网代理，保留原目标域名和证书校验。

### 需要设备域名、HTTPS 或多个端口的应用

展开「应用访问私网」，点击「复制私网代理地址」，将其配置为 Cage 内应用的 HTTP 代理。代理支持 HTTP 和 HTTPS CONNECT，仅连接当前私网中可见的设备；请只为需要访问私网的应用配置它。该专用代理拒绝公网目标，不能用来替代应用原有的公网代理。

复制的地址包含本地访问凭据，不要分享给他人。组件进程重启后需重新复制代理地址。

Cage 使用内嵌 Tailscale 节点，自动为已发现的设备配置 SSH 私网传输。其他应用通过本地连接地址或 HTTP 代理访问 TCP 服务。系统 VPN、任意应用直接使用私网地址、UDP、子网路由和出口节点未启用。此功能不接管宿主机的 Tailscale 或系统网络。

### 从 Cage SSH 到其他设备

目标设备需开启 SSH 服务，并允许 Cage 通过私网访问对应的 TCP 端口。在「使用设备 → SSH 连接」填写目标系统用户名，点击「复制 SSH 命令」，在 Cage 终端运行。命令使用设备的私网 IPv4，首次连接请按下文核对主机身份。认证使用目标服务支持的密码或密钥，Cage 不会自动导入宿主机私钥。

#### 用设备短名连接

普通 `ssh`、SFTP 和使用 OpenSSH 的工具可直接用已发现设备的私网 IPv4、全名或短名。想在新对话中复用，优先选「使用设备」里全名的第一段。例如 `devbox.lab.example` 的短名是 `devbox`，可能与列表标题不同。短名有歧义时改用全名。

以下示例通过公钥免密登录 Windows 或 Linux 的 OpenSSH 服务（端口 22）。若目标的该端口已由 [Tailscale SSH](https://tailscale.com/docs/features/tailscale-ssh) 接管，请按它的规则授权。

在 Cage 普通终端编辑 `~/.ssh/config`。保留 Cage 的全局 `Include`，不要编辑它指向的自动生成文件。在 `Include` 之后、通配规则之前加入下例，换成自己的短名、目标用户名和密钥路径。若后面紧接原有的全局设置，先用单独一行 `Host *` 恢复其作用范围。

```text
Host devbox
    User alice
    IdentityFile ~/.ssh/id_ed25519
    IdentitiesOnly yes
    PreferredAuthentications publickey
```

在实际发起连接的终端运行 `ssh -G devbox`。确认 `proxycommand` 调用 `/usr/local/bin/tailnet` 的 `dial %h %p`，再核对 `hostname`、`port`、`user` 和每一项 `identityfile`。即使设置了 `IdentitiesOnly yes`，[多条密钥配置仍会累加](https://man.openbsd.org/ssh_config#IdentityFile)。`ssh -G` 只显示配置，不能证明已连通。

**自定义别名要单独检查。** 分别运行 `ssh -G cage-target` 和 `ssh -G 100.88.2.4`（换成你的别名和私网 IPv4）。OpenSSH 通常按输入的名字匹配 `Host`。即使两者的 `hostname` 相同，别名也可能缺少私网代理。若私网 IP 也没有代理，先检查内置 Tailscale 的设备清单和全局 `Include`。

若只有别名缺少代理，可改用短名，或将上例首行改成 `Host devbox cage-target`，在这段配置后为别名单独指定代理（替换示例 IP），再用 `ssh -G` 复查。

```text
Host cage-target
    HostName 100.88.2.4
    ProxyCommand /usr/local/bin/tailnet dial %h %p
```

#### 授权目标账号并核对主机身份

**在目标设备上授权。** 优先复用 Cage 中的密钥对。没有时可用 `ssh-keygen -t ed25519` 创建，选择未占用的路径并相应调整 `IdentityFile`。私钥留在 Cage，只把对应 `.pub` 公钥交给目标管理员。按目标 `sshd` 生效的 `AuthorizedKeysFile` 查找授权文件。缺少该公钥时才追加一整行，保留已有条目和限制。面板中的「从其他设备 SSH 到 Cage」仅用于反向连接。

- Linux 通常用目标账号的 `~/.ssh/authorized_keys`。目录和文件归该账号所有，常用权限分别为 `700`、`600`。
- Windows 普通账号通常用目标用户目录下的 `.ssh\authorized_keys`。检查 `%ProgramData%\ssh\sshd_config` 中的 `Match Group administrators`。若命中[默认管理员规则](https://learn.microsoft.com/zh-cn/windows-server/administration/openssh/openssh-server-configuration#authorizedkeysfile)，匹配的管理员共用 `%ProgramData%\ssh\administrators_authorized_keys`。确认授权范围后再由管理员追加，文件 ACL 仅允许 Administrators 和 SYSTEM，后者需完全控制。

**核对目标主机身份。** 通过目标控制台或可信管理通道取得 SSH 主机公钥指纹。以 Ed25519 为例，在目标设备上查看指纹的命令如下。

- Linux 终端用 `ssh-keygen -lf /etc/ssh/ssh_host_ed25519_key.pub`。
- Windows PowerShell 用 `ssh-keygen -lf "$env:ProgramData\ssh\ssh_host_ed25519_key.pub"`。

使用默认的交互确认模式时，在 Cage 终端运行 `ssh devbox whoami`，仅在提示的算法和指纹一致时确认。已启用 `StrictHostKeyChecking yes` 时，先通过可信通道将主机公钥按生效的主机名或 IP 登记到对应的 `known_hosts`。指纹不符或已变更时停止连接，向管理员核实。

新开一个 Cage 终端，沿用核对指纹时的目标名。私钥有口令时，确保这个终端能使用已解锁的 SSH agent。用 `-S none` 避免复用旧连接，核对两条命令的退出码均为 0，且账号和主机名符合预期。

```sh
ssh -S none -o BatchMode=yes -o StrictHostKeyChecking=yes devbox whoami
ssh -S none -o BatchMode=yes -o StrictHostKeyChecking=yes devbox hostname
```

仅凭返回值无法确定实际通道和密钥。如有疑问，给 `ssh` 加上 `-v`，在本地检查执行的代理命令和服务端接受的公钥。超时先查内置 Tailscale、代理和端口，`Permission denied (publickey)` 则查目标账号、密钥和授权文件权限。

#### 在新对话中复用设备称呼

在 Cage 普通终端打开 `~/.claude/CLAUDE.md`，保留原文，追加一句「当我说‘测试主机’时，请在 Cage 终端用 `ssh devbox` 执行我指定的命令。」Cage 中的 Claude Code 终端和 Desktop 本地 Code 标签页可[共享用户指令](accounts.md#共享技能插件钩子和记忆)。若提示同名文件冲突，先按账号指南处理。

Desktop 普通聊天可在[账号指令](https://support.claude.com/en/articles/10185728-use-claude-s-personalization-features)（Settings → Your Claude → Instructions）单独保存称呼。指令不会授予终端权限。新开对话，试问「请在测试主机上分别执行 whoami 和 hostname」。确认所用工具能访问同一 Cage 环境的 SSH 配置，并核对结果。没有这类工具时请切到 Code。

以上流程改编自 [RUOKUNH 的 Cage 0.2.2 操作记录](https://github.com/Lee-xeo/Claude-Cage/issues/1203)。原记录在自定义别名 `cage-target` 的配置中为账号 Desktop 显式指定了普通用户家目录，如 `ProxyCommand env HOME=/home/guest /usr/local/bin/tailnet dial %h %p`（替换示例目录）。自 0.2.3 起，[`tailnet dial` 会在 Desktop 家目录找不到控制文件时再查普通用户家目录](https://github.com/Lee-xeo/Claude-Cage/pull/1160)，通常无需指定 `HOME`。自定义别名仍需单独核对。

## 从其他设备 SSH 到 Cage

仅在需要远程终端、SFTP 或编辑器连接时，展开「从其他设备 SSH 到 Cage」。将连接设备的 SSH 公钥添加到面板，私钥保留在原设备。面板接受一条公钥，不接受私钥或带有限制选项的 `authorized_keys` 条目。

复制面板给出的命令，在连接设备的终端运行，例如：

```sh
ssh cage@100.88.2.3
```

首次连接时核对并保存 SSH 服务端指纹。登录后拥有当前 Cage 环境普通用户的权限，可使用交互终端、远程命令、SFTP 和 SSH 本地端口转发。移除公钥可拒绝该密钥的新连接；断开 Tailscale 可结束已有私网连接。

这里使用标准 SSH 公钥认证。Tailscale 专用的「Tailscale SSH」身份认证需另行配置，登录 Tailscale 本身不自动授予系统 SSH 权限。

## 断开、退出与数据保留

「断开连接」结束私网连接与服务映射，保留登录状态、公钥和 SSH 服务端身份。重新连接沿用原设备；本地服务地址需要重新创建。「退出登录」撤销当前登录，下次连接需要浏览器重新授权，已添加的 SSH 公钥保留。

私网外层通信继续经过 Cage 的受控出口。公网 UDP 受限时，Tailscale 通过中继传输。暂停 Cage 联网、代理中断、环境停止或后台退出会影响私网连接。环境重新启动后恢复已启用的 Tailscale 身份。

设备间访问仍受 Tailscale 网络规则控制。连接到其他设备后，命令的权限和网络行为由目标设备管理。
