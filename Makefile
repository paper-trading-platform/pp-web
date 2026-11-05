# pp-web: fans out to each component's own targets.
COMPONENTS := dashboard

.PHONY: test lint

test lint:
	@for d in $(COMPONENTS); do \
		if ! $(MAKE) --no-print-directory -C $$d $@; then \
			printf '%s\n' "$@ failed in web/$$d" >&2; \
			exit 1; \
		fi; \
	done
