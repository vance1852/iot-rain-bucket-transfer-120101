# 翻斗雨量台的跨相位接水与短时雨强恢复

fixtures/program.txt 保存现场规程或设备约定。fixtures/records.json 保存与之对应的合成设备记录。

## 交换约定

ml 为毫升，tick 为秒。tipStart / tipEnd 定义翻转死区，bucketTop 读范围。weight 带 tray 与测量误差，empty 与 seat 有各自触点，转移命令不改变接水归属。rating 给出量具误差、配重时限、进水上界和托盘容量。短稳时的重量包括已承接的全部水。

## 读取资料

fixtures/wire.json 含两次 TCP 连接的分片，十六进制内容拼接后为 UTF-8 的换行分隔 JSON。测试只用回环地址重新传送字节。channel 标明记录种类，session 是来源局部键，record 为原记录。分片边界没有消息含义。

使用 Node.js 24.22.2 和标准库。运行 node --test 核对输入及回环通信，运行 node input.mjs 查看输入摘要。读取入口也接受同结构资料目录。manifest.json 保存现场规程和记录原件的 SHA-256。
