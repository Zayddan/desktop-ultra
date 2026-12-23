package sysmgr

import (
	"slices"
	"strings"
	"testing"
)

// Outputs captured from Rocky Linux 9 (dnf 4.14) and Fedora 41 (dnf5 5.2).

func TestDnfCheckUpdate(t *testing.T) {
	out := "\ncurl-minimal.x86_64                    7.76.1-44.el9_9.1                  baseos\n" +
		"glibc-common.x86_64                    2.34-290.el9_9.3                   baseos\n" +
		"xz-libs.x86_64 1:5.8.1-4.fc41 updates\n" +
		"Obsoleting Packages\n" +
		"grub2-tools.x86_64  1:2.06-1.el9  baseos\n"
	ups := parseDnfCheckUpdate([]byte(out))
	if len(ups) != 3 || ups[0].Name != "curl-minimal" || ups[0].Arch != "x86_64" || ups[0].To != "7.76.1-44.el9_9.1" || ups[0].Origin != "baseos" || ups[2].To != "1:5.8.1-4.fc41" {
		t.Fatalf("%+v", ups)
	}
}

func TestDnfAdvisories(t *testing.T) {
	out := "RLSA-2026:100686 Important/Sec. curl-minimal-7.76.1-44.el9_9.1.x86_64\n" +
		"RLSA-2026:109517 Moderate/Sec.  glib2-2.68.4-29.el9_9.2.x86_64\n" +
		"RLSA-2026:110819 Important/Sec. glibc-minimal-langpack-2.34-290.el9_9.2.x86_64\n" +
		"FEDORA-2026-ab12 security Moderate xz-libs-1:5.8.1-4.fc41.x86_64 2026-12-01 10:00:00\n" +
		"RLBA-2026:1 bugfix tzdata-2026a-1.el9.noarch\n"
	got := parseDnfAdvisories([]byte(out))
	for _, n := range []string{"curl-minimal", "glib2", "glibc-minimal-langpack", "xz-libs"} {
		if !got[n] {
			t.Errorf("%s missing from %v", n, got)
		}
	}
	if got["tzdata"] {
		t.Error("bugfix advisory counted as security")
	}
}

func TestDnfPlan(t *testing.T) {
	dnf4 := `Last metadata expiration check: 0:00:02 ago on Sat Dec 19 12:50:11 2026.
Dependencies resolved.
================================================================================
 Package               Arch      Version                     Repository    Size
================================================================================
Installing:
 httpd                 x86_64    2.4.62-13.el9_9.10          appstream     48 k
 nano                  x86_64    5.6.1-7.el9                 baseos       691 k
Installing dependencies:
 apr                   x86_64    1.7.0-12.el9_3              appstream    122 k
 python3-some-really-long-package-name-here
                       noarch    1.0-1.el9                   appstream     12 k
Upgrading:
 glibc                 x86_64    2.34-290.el9_9.3            baseos       2.0 M

Transaction Summary
================================================================================
Install  4 Packages
Operation aborted.
`
	p, err := parseDnfPlan(dnf4)
	if err != nil || len(p.Install) != 4 || p.Install[3].Name != "python3-some-really-long-package-name-here" || p.Install[3].Version != "1.0-1.el9" || len(p.Upgrade) != 1 || p.Upgrade[0].Version != "2.34-290.el9_9.3" {
		t.Fatalf("dnf4: %+v %v", p, err)
	}
	dnf5 := `Package Arch   Version       Repository                            Size
Removing:
 tar    x86_64 2:1.35-4.fc41 84fc6841daa743e58e785b557d039906   2.9 MiB
Removing dependent packages:
 rpm-build x86_64 4.20-1.fc41 @System 1 MiB

Transaction Summary:
 Removing:           2 packages

After this operation, 3 MiB will be freed (install 0 B, remove 3 MiB).
Operation aborted by the user.
`
	p, err = parseDnfPlan(dnf5)
	if err != nil || len(p.Remove) != 2 || p.Remove[0] != (PlanItem{"tar", "2:1.35-4.fc41"}) || len(p.Install) != 0 {
		t.Fatalf("dnf5: %+v %v", p, err)
	}
	for out, want := range map[string]string{
		"Failed to resolve the transaction:\nNo match for argument: nopenope\nYou can try to add to command line:\n":                   "No match for argument: nopenope",
		"Failed to resolve the transaction:\nProblem: The operation would result in removing the following protected packages: sudo\n": "protected packages: sudo",
		"No match for argument: sudo\nNo packages marked for removal.\nDependencies resolved.\nNothing to do.\nComplete!\n":            "No match for argument: sudo",
		"Last metadata expiration check: 0:00:02 ago\nNo match for argument: htop\nError: Unable to find a match: htop\n":              "No match for argument: htop",
		"Unknown argument \"--\" for command \"install\".\n":                                                                           "Unknown argument",
	} {
		if _, err := parseDnfPlan(out); err == nil || !strings.Contains(err.Error(), want) {
			t.Errorf("%q: got %v, want %q", out, err, want)
		}
	}
}

func TestAptPlan(t *testing.T) {
	out := `NOTE: This is only a simulation!
Reading package lists...
Inst libssl3t64 [3.5.9-1~deb13u1] (3.5.10-1~deb13u1 Debian-Security:13/stable-security [amd64])
Inst nginx-common (1.26.3-3+deb13u1 Debian:13.2/stable [all])
Inst nginx (1.26.3-3+deb13u1 Debian:13.2/stable [amd64])
Remv nano [8.4-1]
Conf nginx (1.26.3-3+deb13u1 Debian:13.2/stable [amd64])
`
	p, err := parseAptPlan(out)
	if err != nil || len(p.Install) != 2 || p.Install[1] != (PlanItem{"nginx", "1.26.3-3+deb13u1"}) || len(p.Upgrade) != 1 || p.Upgrade[0].Version != "3.5.10-1~deb13u1" || len(p.Remove) != 1 || p.Remove[0] != (PlanItem{"nano", "8.4-1"}) {
		t.Fatalf("%+v %v", p, err)
	}
	if _, err := parseAptPlan("E: Unable to locate package nopenope\n"); err == nil || err.Error() != "Unable to locate package nopenope" {
		t.Fatal(err)
	}
}

func TestJobProgress(t *testing.T) {
	j := &PackageJob{Percent: -1}
	lines := j.readOutput("dlstatus:1:4.5:Retrieving file 1 of 1\npmstatus:dpkg-exec:0:Running dpkg\npmstatus:nano:20:Unpacking nano (amd64)\nUnpacking nano (8.4-1) ...\n")
	if len(lines) != 1 || lines[0] != "Unpacking nano (8.4-1) ..." || j.Percent != 20 || j.Phase != "Unpacking nano (amd64)" {
		t.Fatalf("apt: %v %+v", lines, j)
	}
	j = &PackageJob{Percent: -1}
	j.readOutput("(1/4): nano-5.6.1-7.el9.x86_64.rpm   1.2 MB/s | 691 kB  00:00\n  Installing       : nano-5.6.1-7.el9.x86_64                1/4 \n")
	if j.Phase != "Installing nano-5.6.1-7.el9.x86_64" || j.Percent != 25 {
		t.Fatalf("dnf4: %+v", j)
	}
	j = &PackageJob{Percent: -1}
	j.readOutput("[3/4] Installing nano-0:8.1-1.fc41.x86_64 100% |   1.2 MiB/s |   2.9 MiB |  00m00s\n")
	if j.Phase != "Installing nano-0:8.1-1.fc41.x86_64" || j.Percent != 75 {
		t.Fatalf("dnf5: %+v", j)
	}
}

func TestNevraName(t *testing.T) {
	for in, want := range map[string]string{
		"glibc-common-2.34-290.el9_9.2.x86_64": "glibc-common",
		"xz-libs-1:5.8.1-4.fc41.x86_64":        "xz-libs",
		"Important/Sec.":                       "",
		"2026-12-01":                           "",
	} {
		if got := nevraName(in); got != want {
			t.Errorf("%s: %q, want %q", in, got, want)
		}
	}
}

func TestAptKeepsStdoutForPackageScripts(t *testing.T) {
	for _, kind := range []string{"refresh", "upgrade", "update", "install", "remove"} {
		argv := jobCommand("apt", kind, []string{"smartmontools"})
		if !slices.Contains(argv, "APT::Status-Fd=3") || !strings.Contains(argv[2], "3>&1") {
			t.Errorf("%s: %q", kind, argv)
		}
	}
}
