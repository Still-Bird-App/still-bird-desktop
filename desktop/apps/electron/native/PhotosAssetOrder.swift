/// PhotoKit can return assets in any order and omit identifiers that no longer exist.
func assetsInIdentifierOrder<Assets: Sequence>(_ identifiers: [String], fetched: Assets,
                                               id: KeyPath<Assets.Element, String>) -> [Assets.Element] {
    var byID: [String: Assets.Element] = [:]
    for asset in fetched { byID[asset[keyPath: id]] = asset }
    return identifiers.compactMap { byID[$0] }
}
