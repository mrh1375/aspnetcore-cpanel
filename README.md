# CPanel.AspNetCore

بستهٔ NuGet برای برنامه‌های ASP.NET Core 10 روی Linux x64 با LiteSpeed و Setup Node.js App در cPanel. فایل‌های راه‌انداز و پروفایل انتشار در بسته قرار دارند. نام اسمبلی از ساخت پروژه استخراج می‌شود. برای هر برنامه فقط یک ریشهٔ خصوصی، دامنه و تنظیمات محیطی لازم است.

## افزودن به پروژه

در نمونهٔ زیر، مسیر فایل پروژه و پوشهٔ بسته‌های محلی را متناسب با محیط خود تنظیم کنید.

```bash
project=./App.csproj
dotnet nuget add source "$PWD/artifacts/packages" --name cpanel-local
dotnet add "$project" package CPanel.AspNetCore --version 1.0.0
```

بعد از ساخت برنامه و پیش از middlewareهای برنامه، متد زیر را یک بار فراخوانی کنید. در اجرای عادی توسعه، بدون تنظیم سوکت، این متد عبور می‌کند.

```csharp
using CPanel.AspNetCore;

var builder = WebApplication.CreateBuilder(args);
var app = builder.Build();
app.UseCPanel();
app.MapGet("/", () => "OK");
app.Run();
```

در ریشهٔ برنامه، اتصال دیگری برای Kestrel تعریف نکنید. اگر پروژه از قبل راه‌انداز یا پروفایل اختصاصی دارد، ثبت کپی فایل قدیمی را از csproj حذف کنید. پروفایل CPanel داخل NuGet است و خودکار بارگذاری می‌شود.

```bash
dotnet publish "$project" -c Release -r linux-x64 -p:PublishProfile=CPanel
```

خروجی در `artifacts/<Assembly>-framework-dependent.zip` قرار می‌گیرد. بسته به‌صورت موقت در مسیر تازه ساخته می‌شود و پس از موفقیت جایگزین ZIP قبلی می‌شود. از `-o` و `--no-build` در این پروفایل استفاده نکنید. فایل تنظیمات عمومی `appsettings.json` در صورت وجود همراه خروجی است. تنظیمات محیطی مانند `appsettings.Production.json` و `appsettings.Development.json` حذف می‌شوند. اسرار را در متغیرهای محیطی هاست نگهداری کنید و محتوای ZIP را قبل از انتقال بازبینی کنید.

## تنظیم هاست

در Terminal وجود فرمان flock و هر دو Runtime نسخهٔ ۱۰ را بررسی کنید. اگر dotnet در PATH نیست، مسیر کامل فایل اجرایی را به کار ببرید.

```bash
uname -m
command -v flock
dotnet --list-runtimes
```

در Setup Node.js App، ریشهٔ اختصاصی خارج از public_html، دامنه در مسیر /، حالت Production، Node.js 24 و Startup file برابر app.js را انتخاب کنید. هاست باید اجازهٔ اجرای پردازهٔ فرزند، ساخت سوکت یونیکس و قفل flock را بدهد. مسیر کامل سوکت `<root>/tmp/cpanel/http.sock` حداکثر ۱۰۷ بایت باشد. برای هر برنامه یک ریشهٔ جداگانه با دسترسی ۷۰۰ در نظر بگیرید. گواهی TLS و Force HTTPS Redirect را قبل از فعال‌سازی تنظیم کنید. پراکسی به HTTPS بودن ورودی عمومی متکی است.

| متغیر در پنل | مقدار |
| --- | --- |
| `AllowedHosts` | الزامی، نام دامنه بدون طرح یا پورت، مانند `app.example.com` |
| `DotnetPath` | مسیر مطلق dotnet در صورت نیاز، مانند `/home/ACCOUNT/dotnet10/dotnet` |
| `NODE_OPTIONS` | `--v8-pool-size=1`، در صورت وجود گزینه‌های دیگر به آن‌ها اضافه شود |
| `UV_THREADPOOL_SIZE` | `1` |
| `MaintenanceCommands` | اختیاری، فرمان‌های مجاز برای اجرای دستی با جداکنندهٔ `;` |

چند دامنه را با `;` جدا کنید. برای کمترین NLWP در صورت امکان تعداد ورودی‌های Node را روی یک بگذارید. فایل ZIP را در ریشهٔ خصوصی استخراج کنید و برنامه را Restart کنید. نصب npm لازم نیست. این راه‌انداز برای HTTP معمولی با مهلت بی‌فعالیتی ۳۰ ثانیه و بدون ارتقای WebSocket طراحی شده است.

هنگام ارتقا، ابتدا برنامه را متوقف کنید و منتظر خروج dotnet بمانید. فایل‌های نسخهٔ جدید را با هم جایگزین کنید. داده‌ها، کلیدهای Data Protection و تنظیمات پنل را نگه دارید. هنگام اجرا پوشهٔ `tmp/cpanel` را حذف نکنید. پوشهٔ قفل باید در تمام عمر پردازه ثابت بماند.

## تنظیم تعداد تردها

در پروفایل انتشار، Workstation GC بدون GC پس‌زمینه، Tiered Compilation خاموش، حداقل یک و حداکثر دو ترد کاری تنظیم شده است. راه‌انداز یک پردازندهٔ منطقی و یک ترد سوکت برای ‎.NET تنظیم می‌کند و پایش فایل‌های تنظیمات و Diagnostics را خاموش می‌کند. خاموش کردن GC پس‌زمینه می‌تواند مکث جمع‌آوری حافظه را طولانی‌تر کند. سقف ThreadPool فقط تردهای کاری را محدود می‌کند. برنامه‌های دارای عملیات همگام یا انتظار مسدودکننده ممکن است با سقف یک ترد متوقف شوند.

با پارامتر `CPanelMaxWorkers` می‌توانید سقف تردهای کاری را از ۱ تا ۹۹ تعیین کنید. مقدار پیش‌فرض ۱ است. نمونهٔ زیر سقف را روی یک ترد می‌گذارد. پیش از استقرار، این مقدار را با بار واقعی برنامه آزمایش کنید.

```bash
dotnet publish "$project" -c Release -r linux-x64 -p:PublishProfile=CPanel -p:CPanelMaxWorkers=1
```

برای تشخیص سهم هر برنامه، مسیر اجرای پردازه را کنار PID بررسی کنید. پردازهٔ دارای PPID برابر ۱ ممکن است هنوز به ورودی‌های فعال سرویس بدهد.

```bash
ps -u "$(id -u)" -o pid,ppid,nlwp,etime,comm --sort=-nlwp
readlink /proc/PID/cwd
ps -T -p PID -o tid,comm
```

## انتقال برنامهٔ موجود

اگر برنامه راه‌انداز اختصاصی دارد، ثبت کپی آن را از فایل پروژه حذف کنید تا بسته بتواند `app.js` را در ریشهٔ خروجی قرار دهد. در مسیر اجرای وب، فراخوانی راه‌انداز قبلی را با `app.UseCPanel()` جایگزین کنید. نام اسمبلی از فایل `cpanel.entry` خوانده می‌شود.

متغیرهای محیطی مورد نیاز برنامه را در پنل تعریف کنید. برای داده‌های ماندگار، مسیرهای مطلق خارج از پوشهٔ انتشار را به کار ببرید. هنگام اجرای دستی در ترمینال، همان تنظیمات محیطی را در دسترس برنامه قرار دهید.

## اجرای فرمان‌های نگهداری

اگر برنامه فرمان نگهداری دارد، نام دقیق فرمان‌های مجاز را در `MaintenanceCommands` با جداکنندهٔ `;` ثبت کنید. هر فرمان با `--` و یک حرف کوچک انگلیسی شروع می‌شود و می‌تواند در ادامه حروف کوچک انگلیسی، رقم و خط تیره داشته باشد. راه‌انداز در هر اجرا یک فرمان را به برنامه می‌دهد.

برای نمونه، اگر برنامه فرمان `--check` را پشتیبانی می‌کند، از ریشهٔ برنامه اجرا کنید.

```bash
export MaintenanceCommands=--check
node app.js --check
```

## منابع

[تنظیمات ThreadPool در ‎.NET](https://learn.microsoft.com/en-us/dotnet/core/runtime-config/threading) · [تنظیمات GC](https://learn.microsoft.com/en-us/dotnet/core/runtime-config/garbage-collector) · [پارامترهای Node.js](https://nodejs.org/api/cli.html#--v8-pool-sizenum) · [LiteSpeed و Node.js](https://docs.litespeedtech.com/lsws/extapp/nodejs/)
