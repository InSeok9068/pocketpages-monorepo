"use strict";

function createNavigationFeatureHandlers(deps) {
  const {
    collectPathContexts,
    collectStaticRequireCallContexts,
    getPathContextAtOffset,
    getRequirePathContextAtOffset,
    normalizePath,
  } = deps;

  return {
    getDefinitionTarget(service, filePath, documentText, offset) {
      const customDefinitionTarget = service.getCustomDefinitionTarget(filePath, documentText, offset);
      if (customDefinitionTarget) {
        return customDefinitionTarget;
      }

      return service.getTypeScriptDefinitionTarget(filePath, documentText, offset);
    },

    getCustomDefinitionTarget(service, filePath, documentText, offset) {
      const pathContext = getPathContextAtOffset(documentText, offset, { filePath });
      if (pathContext) {
        return service.resolvePathContextTarget(filePath, pathContext);
      }

      const requireContext = getRequirePathContextAtOffset(documentText, offset, { filePath });
      if (requireContext) {
        return service.projectIndex.resolveRequireTarget(filePath, requireContext.value, requireContext);
      }

      const context = service.getModuleMemberContextForNavigation(filePath, documentText, offset);
      const definition = service.getModuleMemberDefinitionInfo(filePath, context);
      return definition
        ? { filePath: definition.filePath, line: definition.line, character: definition.character }
        : null;
    },

    getRenameInfo(service, filePath, documentText, offset, options = {}) {
      const customRenameInfo = service.getCustomRenameInfo(filePath, documentText, offset, options);
      if (customRenameInfo) {
        return customRenameInfo;
      }

      return service.getTypeScriptRenameInfo(filePath, documentText, offset, options);
    },

    getCustomRenameInfo(service, filePath, documentText, offset, options = {}) {
      if (service.shouldCancelOperation(options)) {
        return null;
      }

      const context = service.getModuleMemberContextForNavigation(filePath, documentText, offset);
      if (!context) {
        const moduleExportContext = service.getModuleExportRenameContext(filePath, documentText, offset, options);
        return moduleExportContext ? { canRename: true, ...moduleExportContext } : null;
      }
      if (context.canRenameModuleMember === false && !options.includeModuleAliases) {
        return null;
      }
      const moduleDefinitionInfo = service.getModuleMemberDefinitionInfo(filePath, context);
      if (!moduleDefinitionInfo) {
        return null;
      }

      const moduleRename = service.getModuleRenameLocations(moduleDefinitionInfo, {
        [normalizePath(moduleDefinitionInfo.filePath)]: service.getDocumentOverride(
          moduleDefinitionInfo.filePath
        ),
      }, options);
      if (service.shouldCancelOperation(options)) {
        return null;
      }

      if (!moduleRename.canRename) {
        return {
          canRename: false,
          localizedErrorMessage:
            moduleRename.localizedErrorMessage || "Unable to rename this module member.",
          start: context.start,
          end: context.end,
          placeholder: context.memberName,
        };
      }

      return {
        canRename: true,
        source: context.kind,
        start: context.start,
        end: context.end,
        placeholder: context.memberName,
        moduleDefinitionInfo,
      };
    },

    getTypeScriptRenameInfo(service, filePath, documentText, offset, options = {}) {
      if (service.shouldCancelOperation(options)) {
        return null;
      }

      if (
        service.isPocketPagesPathLiteralAtOffset &&
        service.isPocketPagesPathLiteralAtOffset(filePath, documentText, offset)
      ) {
        return null;
      }

      const virtualState = service.getVirtualStateAtOffset(filePath, documentText, offset, {
        preferTemplateDocument: true,
        requirePreparedVirtualState: options.requirePreparedVirtualState === true,
      });
      if (!virtualState || service.shouldCancelOperation(options)) {
        return null;
      }

      const renameInfo = service.languageService.getRenameInfo(
        virtualState.virtual.fileName,
        virtualState.virtualOffset,
        {
          allowRenameOfImportPath: false,
        }
      );
      if (!renameInfo || service.shouldCancelOperation(options)) {
        return null;
      }
      // TypeScript reports no trigger span for symbols that cannot be renamed.
      if (!renameInfo.canRename) {
        return {
          canRename: false,
          localizedErrorMessage: renameInfo.localizedErrorMessage,
        };
      }

      const span = service.mapVirtualSpanToDocumentSpan(
        virtualState.virtual.fileName,
        renameInfo.triggerSpan.start,
        renameInfo.triggerSpan.length
      );
      if (!span) {
        return null;
      }
      const { start, end } = span;
      const sharedNameMessage = service.getSharedRenameBlockMessage(
        filePath,
        virtualState,
        documentText.slice(start, end)
      );
      if (sharedNameMessage) {
        return {
          canRename: false,
          isSharedName: true,
          localizedErrorMessage: sharedNameMessage,
        };
      }

      return {
        canRename: true,
        start,
        end,
        placeholder: documentText.slice(start, end),
        source: "typescript",
      };
    },

    getRenameEdits(service, filePath, documentText, offset, newName, options = {}) {
      const customEdits = service.getCustomRenameEdits(filePath, documentText, offset, newName, options);
      if (customEdits || service.shouldCancelOperation(options)) {
        return customEdits;
      }

      return service.getTypeScriptRenameEdits(filePath, documentText, offset, newName, options);
    },

    getCustomRenameEdits(service, filePath, documentText, offset, newName, options = {}) {
      const renameInfo = service.getCustomRenameInfo(filePath, documentText, offset, options);
      if (!renameInfo) {
        return null;
      }

      if (!renameInfo.canRename) {
        return {
          canRename: false,
          localizedErrorMessage:
            renameInfo.localizedErrorMessage || "Unable to rename this module member.",
          edits: [],
        };
      }

      const newNameError = deps.getNewNameError(newName);
      if (newNameError) {
        return { canRename: false, localizedErrorMessage: newNameError, edits: [] };
      }

      const overrides = { [normalizePath(filePath)]: documentText };
      const moduleFilePath = normalizePath(renameInfo.moduleDefinitionInfo.filePath);
      const memberName = renameInfo.placeholder;
      const refuse = (localizedErrorMessage) => ({ canRename: false, localizedErrorMessage, edits: [] });
      const exportedMembers = service.projectIndex.getModuleExportedMembers(
        moduleFilePath,
        overrides[moduleFilePath] ?? service.getDocumentOverride(moduleFilePath)
      );
      if (newName !== memberName && exportedMembers.some((entry) => entry.memberName === newName)) {
        return refuse(`This module already exports "${newName}".`);
      }

      const definitionEdits = service.getModuleDefinitionRenameEdits(
        renameInfo.moduleDefinitionInfo,
        newName,
        overrides,
        options
      );
      if (service.shouldCancelOperation(options)) {
        return null;
      }
      if (!definitionEdits.length) {
        return refuse("Unable to rename this module member.");
      }

      const uniqueEdits = new Map(definitionEdits.map((edit) => [`${edit.filePath}:${edit.start}:${edit.end}`, edit]));
      // A shorthand expansion must replace, not overlap, a plain TypeScript edit at the same span.
      for (const edit of service.collectModuleMemberUsageEdits(moduleFilePath, memberName, newName, overrides, options)) {
        uniqueEdits.set(`${edit.filePath}:${edit.start}:${edit.end}`, edit);
      }
      const edits = [...uniqueEdits.values()];
      const blockMessage =
        service.getUntrackedModuleUseMessage(moduleFilePath, memberName, edits, overrides, options) ||
        service.getRenameConflictMessage(edits, memberName, newName, overrides);
      if (service.shouldCancelOperation(options)) {
        return null;
      }
      return blockMessage ? refuse(blockMessage) : { canRename: true, edits };
    },

    getTypeScriptRenameEdits(service, filePath, documentText, offset, newName, options = {}) {
      const renameInfo = service.getTypeScriptRenameInfo(filePath, documentText, offset, options);
      if (!renameInfo) {
        return null;
      }

      if (service.shouldCancelOperation(options)) {
        return null;
      }

      if (!renameInfo.canRename) {
        return {
          canRename: false,
          localizedErrorMessage: renameInfo.localizedErrorMessage || "Unable to rename this symbol.",
          edits: [],
        };
      }

      const newNameError = deps.getNewNameError(newName);
      if (newNameError) {
        return { canRename: false, localizedErrorMessage: newNameError, edits: [] };
      }

      const virtualState = service.getVirtualStateAtOffset(filePath, documentText, offset, {
        preferTemplateDocument: true,
        requirePreparedVirtualState: options.requirePreparedVirtualState === true,
      });
      if (!virtualState || service.shouldCancelOperation(options)) {
        return null;
      }

      const renameLocations = service.languageService.findRenameLocations(
        virtualState.virtual.fileName,
        virtualState.virtualOffset,
        false,
        false,
        { providePrefixAndSuffixTextForRename: true }
      ) || [];
      if (service.shouldCancelOperation(options)) {
        return null;
      }

      const uniqueEdits = new Map();
      for (const location of renameLocations) {
        if (service.shouldCancelOperation(options)) {
          return null;
        }

        const mappedLocation = service.mapTypeScriptReferenceToLocation(location, false);
        if (!mappedLocation) {
          continue;
        }

        const editKey = `${mappedLocation.filePath}:${mappedLocation.start}:${mappedLocation.end}:${newName}`;
        if (!uniqueEdits.has(editKey)) {
          uniqueEdits.set(editKey, {
            filePath: mappedLocation.filePath,
            start: mappedLocation.start,
            end: mappedLocation.end,
            newText: `${location.prefixText || ""}${newName}${location.suffixText || ""}`,
          });
        }
      }

      const edits = [...uniqueEdits.values()];
      const conflictMessage = service.getRenameConflictMessage(edits, renameInfo.placeholder, newName, {
        [normalizePath(filePath)]: documentText,
      });
      return conflictMessage
        ? { canRename: false, localizedErrorMessage: conflictMessage, edits: [] }
        : { canRename: true, edits };
    },

    getReferenceTargets(service, filePath, documentText, offset, options = {}) {
      const customReferenceTargets = service.getCustomReferenceTargets(
        filePath,
        documentText,
        offset,
        options
      );
      if (customReferenceTargets) {
        return customReferenceTargets;
      }

      const typeScriptReferences = service.getTypeScriptReferenceTargets(
        filePath,
        documentText,
        offset,
        options
      );
      const fileReferenceContext = service.getPrivateIncludeReferenceContext(filePath);
      if (typeScriptReferences && typeScriptReferences.locations.length) {
        if (
          !fileReferenceContext ||
          typeScriptReferences.hasMappedDefinition ||
          typeScriptReferences.hasExternalReference
        ) {
          return typeScriptReferences.locations;
        }
      }

      if (!fileReferenceContext) {
        return null;
      }

      return service.collectPathReferenceLocations(
        fileReferenceContext.kind,
        fileReferenceContext.targetFilePath,
        service.getPagesCodeOverrides({
          [normalizePath(filePath)]: documentText,
        })
      );
    },

    getCustomReferenceTargets(service, filePath, documentText, offset, options = {}) {
      const pathReferenceContext = service.getPathReferenceContext(filePath, documentText, offset);
      if (pathReferenceContext) {
        return service.collectPathReferenceLocations(
          pathReferenceContext.kind,
          pathReferenceContext.targetFilePath,
          service.getPagesCodeOverrides({
            ...(options.documentOverrides || {}),
            [normalizePath(filePath)]: documentText,
          }),
          options
        );
      }

      const requireContext = getRequirePathContextAtOffset(documentText, offset, { filePath });
      if (requireContext) {
        const targetFilePath = service.projectIndex.resolveRequireTarget(
          filePath,
          requireContext.value,
          requireContext
        );
        if (!targetFilePath) {
          return null;
        }

        return service.collectRequireReferenceLocations(
          targetFilePath,
          {
            [normalizePath(filePath)]: documentText,
          },
          options
        );
      }

      const renameInfo = service.getCustomRenameInfo(filePath, documentText, offset, {
        ...options,
        includeModuleAliases: true,
      });
      if (!renameInfo) {
        return null;
      }

      if (!renameInfo.canRename || !renameInfo.moduleDefinitionInfo) {
        return [];
      }

      const overrides = { [normalizePath(filePath)]: documentText };
      const moduleRename = service.getModuleRenameLocations(renameInfo.moduleDefinitionInfo, overrides, options);
      if (!moduleRename.canRename) {
        return [];
      }

      const uniqueLocations = new Map();
      const addLocation = (location) => {
        if (!location) {
          return;
        }

        const locationKey = `${normalizePath(location.filePath)}:${location.start}:${location.end}`;
        if (!uniqueLocations.has(locationKey)) {
          uniqueLocations.set(locationKey, {
            filePath: normalizePath(location.filePath),
            start: location.start,
            end: location.end,
          });
        }
      };

      for (const location of moduleRename.locations) {
        if (service.shouldCancelOperation(options)) {
          return [];
        }

        const start = location.textSpan.start;
        const end = location.textSpan.start + location.textSpan.length;
        if (
          !options.includeDeclaration &&
          normalizePath(location.fileName) === normalizePath(renameInfo.moduleDefinitionInfo.filePath) &&
          start === renameInfo.moduleDefinitionInfo.start &&
          end === renameInfo.moduleDefinitionInfo.end
        ) {
          continue;
        }

        addLocation({
          filePath: location.fileName,
          start,
          end,
        });
      }

      for (const location of service.collectModuleMemberUsageLocations(
        renameInfo.moduleDefinitionInfo.filePath,
        renameInfo.placeholder,
        overrides,
        options
      )) {
        addLocation(location);
      }

      return [...uniqueLocations.values()];
    },

    getDocumentLinks(service, filePath, documentText) {
      const links = [];

      for (const pathContext of collectPathContexts(documentText, { filePath })) {
        const targetFilePath = service.resolvePathContextTarget(filePath, pathContext);

        if (!targetFilePath) {
          continue;
        }

        links.push({
          start: pathContext.start,
          end: pathContext.end,
          targetFilePath,
          kind: service.isRoutePathAssetFallback(filePath, pathContext, targetFilePath)
            ? "asset-path"
            : pathContext.kind,
          routeSource: pathContext.routeSource || "",
          value: pathContext.value,
        });
      }

      for (const requireContext of collectStaticRequireCallContexts(documentText, { filePath })) {
        const targetFilePath = service.projectIndex.resolveRequireTarget(
          filePath,
          requireContext.value,
          requireContext
        );
        if (!targetFilePath) {
          continue;
        }

        links.push({
          start: requireContext.start,
          end: requireContext.end,
          targetFilePath,
          kind: requireContext.kind,
          value: requireContext.value,
        });
      }

      return links;
    },
  };
}

module.exports = {
  createNavigationFeatureHandlers,
};
