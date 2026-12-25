package monitor

import (
	"fmt"
	"regexp"
)

// Webhook messages go out in the language of whoever set the webhook up:
// the server has no user to ask when it sends them. English is in the code,
// next to each message; other languages are here.
var texts = map[string]map[string]string{
	"fr": {
		"service_failed":         "Le service « {name} » a échoué",
		"task_failed":            "La tâche « {name} » a échoué",
		"cpu_high":               "CPU à {pct} % depuis {minutes} minutes",
		"memory_high":            "Mémoire utilisée à {pct} % depuis {minutes} minutes",
		"cpu_hot":                "Le processeur chauffe trop : {temp} °C",
		"gpu_hot":                "La carte graphique ({name}) chauffe trop : {temp} °C",
		"disk_full":              "« {mount} » est plein à {pct} %",
		"drive_failing":          "Le disque « {name} » est en train de lâcher : sauvegardez ses données maintenant",
		"drive_errors":           "Le disque « {name} » a des erreurs",
		"drive_worn":             "Le disque « {name} » est usé",
		"pool_failed":            "« {name} » a perdu trop de disques : ses données ne sont plus lisibles",
		"pool_degraded":          "« {name} » a perdu un disque : remplacez-le avant qu'un autre ne lâche",
		"pool_rebuilding":        "« {name} » se reconstruit sur un nouveau disque",
		"pool_errors":            "« {name} » a des erreurs sur ses disques",
		"updates_all.one":        "{count} mise à jour à installer",
		"updates_all.other":      "{count} mises à jour à installer",
		"updates_security.one":   "{count} mise à jour de sécurité à installer",
		"updates_security.other": "{count} mises à jour de sécurité à installer",
		"updates_reboot":         "Redémarrez le serveur pour terminer la mise à jour",
		"container_restarting":   "Le conteneur « {name} » redémarre en boucle",
		"container_dead":         "Le conteneur « {name} » est hors service",
		"container_oom":          "Le conteneur « {name} » a été arrêté de force (mémoire épuisée ?)",
		"container_exited":       "Le conteneur « {name} » s'est arrêté avec l'erreur {code}",
		"container_unhealthy":    "Le conteneur « {name} » est défaillant",
		"image_newer":            "Une image « {ref} » plus récente est disponible",
		"msg.oneTitle":           "{host} : {text}",
		"msg.oneText":            "{text} sur {host}.",
		"msg.manyTitle":          "{host} : {count} points demandent votre attention",
		"msg.resolvedTitle":      "{host} : résolu",
		"msg.resolvedOne":        "Ce n'est plus un problème : {text}.",
		"msg.resolvedManyTitle":  "{host} : {count} problèmes résolus",
		"msg.resolvedMany":       "Ce n'est plus un problème :",
		"msg.testTitle":          "Desktop Ultra sur {host}",
		"msg.testText":           "Ceci est un test : les alertes concernant {host} arriveront ici.",
		"msg.open":               "Ouvrir Desktop Ultra",
	},
}

func knownLang(lang string) bool {
	_, ok := texts[lang]
	return lang == "" || lang == "en" || ok
}

var varRe = regexp.MustCompile(`\{(\w+)\}`)

// say is key's text in lang with args filled in, or english.
func say(lang, key, english string, args map[string]any) string {
	t, ok := texts[lang][key]
	if !ok {
		return english
	}
	return varRe.ReplaceAllStringFunc(t, func(s string) string {
		if v, ok := args[s[1:len(s)-1]]; ok {
			return fmt.Sprint(v)
		}
		return s
	})
}

// localized is a's text in lang, from its code.
func localized(lang string, a Alert) string {
	key := a.Code
	if n, ok := a.Args["count"].(int); ok {
		key += map[bool]string{true: ".one", false: ".other"}[n == 1]
	}
	return say(lang, key, a.Text, a.Args)
}
