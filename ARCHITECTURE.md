# ساختار و آزمون استقرار

`src/CPanel.AspNetCore.csproj` کتابخانهٔ ‎.NET 10 با وابستگی به فریم‌ورک مشترک ASP.NET Core است. بستهٔ NuGet فقط به پروژهٔ وب مصرف‌کننده افزوده می‌شود. در انتشار عادی پروژه، دارایی‌های مخصوص cPanel فعال نمی‌شوند.

- `src/build/CPanel.AspNetCore.props` مسیر پروفایل NuGet را هنگام انتخاب CPanel به SDK می‌دهد.
- `src/build/CPanel.pubxml` تنظیمات Runtime و مسیر موقت یکتای انتشار را مشخص می‌کند.
- `src/build/CPanel.AspNetCore.targets` ورودی‌های خروجی را بررسی می‌کند، نام اسمبلی را در cpanel.entry می‌نویسد و ZIP می‌سازد.
- `src/build/app.js` ارتباط HTTP از LiteSpeed به سوکت خصوصی را مدیریت می‌کند. قفل انحصاری پوشه با flock به‌صورت توصیفگر فایل به فرزند منتقل می‌شود. اگر سوکت قبلی باقی مانده باشد، تنها دارندهٔ قفل بعد از بررسی مجدد اتصال، سوکت را حذف می‌کند.
- `src/CPanelHosting.cs` سوکت خصوصی، HTTPS و IP ورودی را در برنامه ثبت می‌کند. هر ورودی Node یک درخواست داخلی باز نگه می‌دارد. پس از قطع آخرین اتصال، سرور دو ثانیه برای اتصال مجدد فرصت می‌دهد و سپس StopApplication را فراخوانی می‌کند.
- `tests/Smoke` یک مصرف‌کنندهٔ مستقل NuGet با نام اسمبلی متفاوت است. `tests/lsnode.js` رفتار واگذاری listener را با سوکت محلی شبیه‌سازی می‌کند. `tests/smoke.py` اجرای چند پردازه، بازیابی، امنیت هدرها، فایل استاتیک، POST و NLWP را بررسی می‌کند.

## ساخت و آزمون محلی

در Linux با SDK نسخهٔ ۱۰، Node.js 24، Python 3 و flock از ریشهٔ مخزن اجرا کنید. برای آزمون به دسترسی ساخت سوکت یونیکس و خواندن وضعیت پردازه‌های خودتان در proc نیاز دارید.

```bash
dotnet build CPanel.AspNetCore.slnx -c Release
dotnet pack src/CPanel.AspNetCore.csproj -c Release --no-build
dotnet publish tests/Smoke/Smoke.csproj -c Release -r linux-x64 -p:PublishProfile=CPanel --source "$PWD/artifacts/packages"
python3 tests/smoke.py tests/Smoke/artifacts/Sample.Web_1-framework-dependent.zip
```

برای آزمون یک برنامهٔ دیگر، مسیر ZIP و یک مسیر GET با پاسخ ۲۰۰ را مشخص کنید. در این حالت، آزمون از همان مسیر برای درخواست‌های هم‌زمان استفاده می‌کند و بررسی‌های ویژهٔ برنامهٔ نمونه را کنار می‌گذارد. با `--load-route` می‌توانید مسیر درخواست‌های هم‌زمان را تغییر دهید. برای بررسی هر فایل عمومی یک بار `--asset` را وارد کنید.

```bash
python3 tests/smoke.py "$archive" --route / --load-route /status --asset /favicon.ico
```

مسیرها را مطابق برنامه تنظیم کنید. آزمون متغیرهای محیطی ترمینال را به برنامه منتقل می‌کند و برای هر اجرا پوشهٔ موقتی می‌سازد. برای آزمون یک فرمان نگهداری پس از توقف برنامه، گزینهٔ `--maintenance-command=--check` را با نام فرمان پشتیبانی‌شده اضافه کنید. آزمون اجرای مجاز و رد شدن همان فرمان پس از حذف مجوز را بررسی می‌کند.

برای آزمون تغییرات بسته با نسخهٔ یکسان، از یک پوشهٔ تازه برای کش NuGet استفاده کنید تا محتوای نسخهٔ کش‌شده به‌جای بستهٔ جدید وارد آزمون نشود. در انتشار نسخهٔ تازه، شمارهٔ نسخهٔ NuGet را افزایش دهید.

</div>
