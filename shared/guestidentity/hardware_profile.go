// SPDX-License-Identifier: Apache-2.0

package guestidentity

import (
	"fmt"
	"io"
	"regexp"
	"strings"
)

type oemTemplate struct {
	vendor         string
	family         string
	biosVendor     string
	biosPrefix     string
	acpiOEMID      string
	acpiTableID    string
	cpuMfr         string
	cpuModels      []string
	memMfr         string
	memParts       []string
	memSpeeds      []int
	batteryMfr     string
	batteryModels  []string
	batteryMinMWh  int
	batteryMaxMWh  int
}

var oemTemplates = map[string]oemTemplate{
	"Dell": {
		vendor:        "Dell Inc.",
		family:        "XPS",
		biosVendor:    "Dell Inc.",
		biosPrefix:    "1.14.",
		acpiOEMID:     "DELL  ",
		acpiTableID:   "DELLSYS ",
		cpuMfr:        "Intel(R) Corporation",
		cpuModels:     []string{"Intel(R) Core(TM) Ultra 7 155H", "Intel(R) Core(TM) i7-1365U", "Intel(R) Core(TM) i5-1345U"},
		memMfr:        "SK Hynix",
		memParts:      []string{"HMCG78AGBSA095N", "HMCG66AGBSA092N"},
		memSpeeds:     []int{5200, 5600, 6400},
		batteryMfr:    "LGC",
		batteryModels: []string{"DELL 4K1VM23", "DELL 7FMXV31"},
		batteryMinMWh: 54000,
		batteryMaxMWh: 72000,
	},
	"Lenovo": {
		vendor:        "LENOVO",
		family:        "ThinkPad",
		biosVendor:    "LENOVO",
		biosPrefix:    "N3QET",
		acpiOEMID:     "LENOVO",
		acpiTableID:   "TP-N3Q  ",
		cpuMfr:        "Intel(R) Corporation",
		cpuModels:     []string{"Intel(R) Core(TM) Ultra 5 125U", "Intel(R) Core(TM) Ultra 7 155U", "AMD Ryzen 7 PRO 7840U w/ Radeon 780M Graphics"},
		memMfr:        "Samsung",
		memParts:      []string{"M425R2GA3BB0-CQK", "M425R1GB4BB0-CQK"},
		memSpeeds:     []int{5200, 5600, 6400},
		batteryMfr:    "Celxpert",
		batteryModels: []string{"5B10W51829", "5B11M90012"},
		batteryMinMWh: 52500,
		batteryMaxMWh: 76000,
	},
	"HP": {
		vendor:        "HP",
		family:        "HP EliteBook",
		biosVendor:    "HP",
		biosPrefix:    "V70 Ver. 01.",
		acpiOEMID:     "HPQOEM",
		acpiTableID:   "SLIC-MPC",
		cpuMfr:        "Intel(R) Corporation",
		cpuModels:     []string{"Intel(R) Core(TM) i7-1355U", "Intel(R) Core(TM) Ultra 7 165U"},
		memMfr:        "Micron Technology",
		memParts:      []string{"MTC8C1084S1SC56BD1", "MTC4C10163S1SC48BA1"},
		memSpeeds:     []int{4800, 5200, 5600},
		batteryMfr:    "Hewlett-Packard",
		batteryModels: []string{"SS03051XL", "RO04056XL"},
		batteryMinMWh: 51300,
		batteryMaxMWh: 68000,
	},
	"ASUS": {
		vendor:        "ASUSTeK COMPUTER INC.",
		family:        "Zenbook",
		biosVendor:    "American Megatrends International, LLC.",
		biosPrefix:    "UX3405MA.",
		acpiOEMID:     "_ASUS_",
		acpiTableID:   "Notebook",
		cpuMfr:        "Intel(R) Corporation",
		cpuModels:     []string{"Intel(R) Core(TM) Ultra 7 155H", "AMD Ryzen 9 8945HS w/ Radeon 780M Graphics"},
		memMfr:        "Micron Technology",
		memParts:      []string{"MT62F2G32D4DS-026"},
		memSpeeds:     []int{5600, 6400},
		batteryMfr:    "ASUSTeK",
		batteryModels: []string{"C41N2109", "C41N2204"},
		batteryMinMWh: 63000,
		batteryMaxMWh: 75000,
	},
	"Framework": {
		vendor:        "Framework",
		family:        "Laptop",
		biosVendor:    "INSYDE Corp.",
		biosPrefix:    "03.05",
		acpiOEMID:     "FRMWRK",
		acpiTableID:   "FRMW0001",
		cpuMfr:        "Advanced Micro Devices, Inc.",
		cpuModels:     []string{"AMD Ryzen 7 7840U w/ Radeon 780M Graphics", "AMD Ryzen 5 7640U w/ Radeon 760M Graphics"},
		memMfr:        "Crucial",
		memParts:      []string{"CT16G56C46S5.M8G1"},
		memSpeeds:     []int{5600},
		batteryMfr:    "NVT",
		batteryModels: []string{"FRANBBAT01"},
		batteryMinMWh: 55000,
		batteryMaxMWh: 61000,
	},
	"System76": {
		vendor:        "System76",
		family:        "Lemur Pro",
		biosVendor:    "coreboot",
		biosPrefix:    "2024-09-12_",
		acpiOEMID:     "SYS76 ",
		acpiTableID:   "LEMP13  ",
		cpuMfr:        "Intel(R) Corporation",
		cpuModels:     []string{"Intel(R) Core(TM) Ultra 7 155U"},
		memMfr:        "Samsung",
		memParts:      []string{"M425R2GA3BB0-CQK"},
		memSpeeds:     []int{5600},
		batteryMfr:    "LGC",
		batteryModels: []string{"S76-BAT-73WH"},
		batteryMinMWh: 73000,
		batteryMaxMWh: 73000,
	},
}

var defaultOEMTemplate = oemTemplate{
	vendor:        "LENOVO",
	family:        "ThinkPad",
	biosVendor:    "LENOVO",
	biosPrefix:    "N3QET",
	acpiOEMID:     "LENOVO",
	acpiTableID:   "TP-N3Q  ",
	cpuMfr:        "Intel(R) Corporation",
	cpuModels:     []string{"Intel(R) Core(TM) Ultra 5 125U", "Intel(R) Core(TM) Ultra 7 155U"},
	memMfr:        "Samsung",
	memParts:      []string{"M425R2GA3BB0-CQK"},
	memSpeeds:     []int{5600},
	batteryMfr:    "Celxpert",
	batteryModels: []string{"5B10W51829"},
	batteryMinMWh: 52500,
	batteryMaxMWh: 76000,
}

var (
	biosDatePattern  = regexp.MustCompile(`^(0[1-9]|1[0-2])/(0[1-9]|[12][0-9]|3[01])/20[2-3][0-9]$`)
	forbiddenVMWords = []string{"qemu", "bochs", "vmware", "virtualbox", "vbox", "xen", "lima", "cage", "seabios"}
)

func containsForbiddenVMWord(s string) bool {
	lower := strings.ToLower(s)
	for _, w := range forbiddenVMWords {
		if strings.Contains(lower, w) {
			return true
		}
	}
	return false
}

func populateHardwareProfile(random io.Reader, id *Identity, profile hardwareProfile) error {
	tmpl, ok := oemTemplates[profile.vendor]
	if !ok {
		tmpl = defaultOEMTemplate
	}
	cpuIdx, err := randomIndex(random, len(tmpl.cpuModels))
	if err != nil {
		return err
	}
	memIdx, err := randomIndex(random, len(tmpl.memParts))
	if err != nil {
		return err
	}
	speedIdx, err := randomIndex(random, len(tmpl.memSpeeds))
	if err != nil {
		return err
	}
	batIdx, err := randomIndex(random, len(tmpl.batteryModels))
	if err != nil {
		return err
	}
	monthIdx, err := randomIndex(random, 12)
	if err != nil {
		return err
	}
	dayIdx, err := randomIndex(random, 28)
	if err != nil {
		return err
	}
	yearIdx, err := randomIndex(random, 3)
	if err != nil {
		return err
	}
	chargeOffset, err := randomIndex(random, 31)
	if err != nil {
		return err
	}
	memSerial, err := randomHostnameSuffix(random, 10)
	if err != nil {
		return err
	}
	diskSerial, err := randomHostnameSuffix(random, 16)
	if err != nil {
		return err
	}
	batSerial, err := randomHostnameSuffix(random, 10)
	if err != nil {
		return err
	}
	assetTag, err := randomHostnameSuffix(random, 8)
	if err != nil {
		return err
	}
	skuSuffix, err := randomHostnameSuffix(random, 6)
	if err != nil {
		return err
	}
	biosRev, err := randomIndex(random, 40)
	if err != nil {
		return err
	}

	id.HardwareVendor = tmpl.vendor
	id.HardwareProduct = profile.model
	id.HardwareFamily = tmpl.family
	id.HardwareSKU = "SKU-" + skuSuffix
	id.HardwareVersion = "1.0"
	id.BoardVendor = tmpl.vendor
	id.BoardProduct = profile.prefix + "-MB"
	id.BoardVersion = "1.0"
	id.BIOSVendor = tmpl.biosVendor
	id.BIOSVersion = fmt.Sprintf("%s%02d", tmpl.biosPrefix, 10+biosRev)
	id.BIOSDate = fmt.Sprintf("%02d/%02d/%04d", monthIdx+1, dayIdx+1, 2024+yearIdx)
	id.ChassisVendor = tmpl.vendor
	id.ChassisAssetTag = "AT-" + assetTag
	id.CPUManufacturer = tmpl.cpuMfr
	id.CPUVersion = tmpl.cpuModels[cpuIdx]
	id.MemoryManufacturer = tmpl.memMfr
	id.MemoryPartNumber = tmpl.memParts[memIdx]
	id.MemorySerial = memSerial
	id.MemorySpeed = tmpl.memSpeeds[speedIdx]
	id.DiskSerial = diskSerial
	id.ACPIOEMID = tmpl.acpiOEMID
	id.ACPIOEMTableID = tmpl.acpiTableID
	id.PowerProfile = "battery"
	id.BatteryManufacturer = tmpl.batteryMfr
	id.BatteryModel = tmpl.batteryModels[batIdx]
	id.BatterySerial = batSerial
	id.BatteryDesignMWh = tmpl.batteryMinMWh
	if tmpl.batteryMaxMWh > tmpl.batteryMinMWh {
		delta, err := randomIndex(random, tmpl.batteryMaxMWh-tmpl.batteryMinMWh+1)
		if err != nil {
			return err
		}
		id.BatteryDesignMWh = tmpl.batteryMinMWh + delta
	}
	id.BatteryChargePct = 58 + chargeOffset
	return nil
}

func generateLinuxHostname(random io.Reader, profile hardwareProfile) (string, error) {
	prefix := strings.ToLower(profile.prefix)
	suffixLen := 4
	if len(prefix)+1+suffixLen > 14 {
		suffixLen = max(3, 14-len(prefix)-1)
	}
	if len(prefix) > 9 {
		prefix = prefix[:9]
	}
	raw, err := randomHostnameSuffix(random, suffixLen)
	if err != nil {
		return "", err
	}
	hostname := prefix + "-" + strings.ToLower(raw)
	if !hostnamePattern.MatchString(hostname) {
		return "", fmt.Errorf("generated linux hostname %q invalid", hostname)
	}
	return hostname, nil
}
